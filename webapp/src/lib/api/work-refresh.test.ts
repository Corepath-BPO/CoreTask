import type { ProjectWorkItem, ProjectWorkItemPage } from '@coretask/types';
import { QueryObserver } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { queryClient, queryKeys } from './query-client';
import {
  REFRESH_COALESCE_MS,
  moveInWorkLists,
  placeWorkItem,
  refreshSoon,
  refreshWork,
  restoreWorkLists,
  snapshotWorkLists,
  workChangeFilters,
} from './work-refresh';

const WS = 'ws-1';
const PROJECT = 'proj-1';

const isStale = (key: readonly unknown[]) => queryClient.getQueryState(key)?.isInvalidated;

const row = (id: string, position: number, extra: Partial<ProjectWorkItem> = {}) =>
  ({ id, position, sectionId: 's1', parentId: null, title: id, ...extra }) as ProjectWorkItem;

const page = (items: ProjectWorkItem[], nextCursor: string | null = null): ProjectWorkItemPage => ({
  items,
  nextCursor,
});

const ids = (key: readonly unknown[]) =>
  queryClient.getQueryData<ProjectWorkItemPage>(key)?.items.map((item) => item.id);

beforeEach(() => queryClient.clear());
afterEach(() => {
  vi.useRealTimers();
  queryClient.clear();
});

describe('workChangeFilters', () => {
  const touched = {
    rows: queryKeys.workItems.list(WS, PROJECT, {}),
    olderRows: [...queryKeys.projectViews.tasks(WS, PROJECT), { page: 1 }],
    subtasks: queryKeys.projectViews.subtasks(WS, PROJECT, 't1'),
    header: queryKeys.projects.detail(WS, PROJECT),
    cards: queryKeys.projects.list(WS, {}),
    panel: queryKeys.tasks.detail(WS, 't1'),
  };
  /** Under the same prefixes, and changed by no task edit. */
  const untouched = {
    savedViews: queryKeys.projectViews.all(WS, PROJECT),
    fieldMetadata: queryKeys.projectViews.metadata(WS, PROJECT),
    starred: queryKeys.projects.starred(WS),
    roster: queryKeys.projects.members(WS, PROJECT),
    otherWorkspace: queryKeys.workItems.list('ws-2', PROJECT, {}),
  };

  it('refreshes the rows, counts and task queries, and nothing else under their prefixes', async () => {
    for (const key of [...Object.values(touched), ...Object.values(untouched)]) {
      queryClient.setQueryData(key, {});
    }

    await refreshWork(workChangeFilters(WS, PROJECT));

    for (const [name, key] of Object.entries(touched)) {
      expect({ name, stale: isStale(key) }).toEqual({ name, stale: true });
    }
    for (const [name, key] of Object.entries(untouched)) {
      expect({ name, stale: isStale(key) }).toEqual({ name, stale: false });
    }
  });

  it('leaves another project’s header alone when one project is named', async () => {
    const other = queryKeys.projects.detail(WS, 'proj-2');
    queryClient.setQueryData(other, {});

    await refreshWork(workChangeFilters(WS, PROJECT));

    expect(isStale(other)).toBe(false);
  });
});

describe('refreshSoon', () => {
  it('marks at once and reads an on-screen query once for a burst of events', async () => {
    vi.useFakeTimers();
    const key = queryKeys.workItems.list(WS, PROJECT, {});
    const queryFn = vi.fn().mockResolvedValue(page([]));
    queryClient.setQueryData(key, page([]));
    const observer = new QueryObserver(queryClient, {
      queryKey: key,
      queryFn,
      staleTime: Infinity,
    });
    const unsubscribe = observer.subscribe(() => {});

    // One write: the new event, the older one beside it, and a rule's echo.
    refreshSoon(workChangeFilters(WS, PROJECT));
    refreshSoon(workChangeFilters(WS, PROJECT));
    refreshSoon(workChangeFilters());

    expect(isStale(key)).toBe(true);
    expect(queryFn).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(REFRESH_COALESCE_MS);

    expect(queryFn).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it('does not read a query nothing shows', async () => {
    vi.useFakeTimers();
    const key = queryKeys.workItems.list(WS, PROJECT, {});
    const queryFn = vi.fn().mockResolvedValue(page([]));
    queryClient.setQueryData(key, page([]));
    queryClient.getQueryCache().find({ queryKey: key })?.setOptions({ queryKey: key, queryFn });

    refreshSoon(workChangeFilters(WS, PROJECT));
    await vi.advanceTimersByTimeAsync(REFRESH_COALESCE_MS);

    expect(isStale(key)).toBe(true);
    expect(queryFn).not.toHaveBeenCalled();
  });
});

describe('placeWorkItem', () => {
  const plain = queryKeys.workItems.list(WS, PROJECT, { limit: 200 });
  const searched = queryKeys.workItems.list(WS, PROJECT, { search: 'invoice' });

  it('replaces a row wherever it is cached', () => {
    queryClient.setQueryData(plain, page([row('a', 1), row('b', 2)]));
    queryClient.setQueryData(searched, page([row('b', 2)]));

    placeWorkItem(WS, PROJECT, row('b', 2, { title: 'renamed' }));

    for (const key of [plain, searched]) {
      const b = queryClient.getQueryData<ProjectWorkItemPage>(key)?.items.find((r) => r.id === 'b');
      expect(b?.title).toBe('renamed');
    }
  });

  it('adds a new row to a plain list in position order', () => {
    queryClient.setQueryData(plain, page([row('a', 1), row('c', 3)]));

    placeWorkItem(WS, PROJECT, row('b', 2));

    expect(ids(plain)).toEqual(['a', 'b', 'c']);
  });

  it('leaves a new row out of a searched list, a later page, and as a subtask', () => {
    queryClient.setQueryData(searched, page([row('a', 1)]));
    const firstPage = queryKeys.workItems.list(WS, PROJECT, {});
    queryClient.setQueryData(firstPage, page([row('a', 1)], 'cursor'));

    placeWorkItem(WS, PROJECT, row('z', 9));
    placeWorkItem(WS, PROJECT, row('child', 0, { parentId: 'a' }));

    expect(ids(searched)).toEqual(['a']);
    expect(ids(firstPage)).toEqual(['a']);
  });
});

describe('moveInWorkLists', () => {
  const key = queryKeys.workItems.list(WS, PROJECT, {});

  it('puts a dropped row between its new neighbours, and back again on failure', () => {
    queryClient.setQueryData(
      key,
      page([row('a', 1), row('b', 2, { sectionId: 's2' }), row('c', 3, { sectionId: 's2' })]),
    );
    const before = snapshotWorkLists(WS, PROJECT);

    moveInWorkLists(WS, PROJECT, 'a', 's2', 'b');

    const moved = queryClient.getQueryData<ProjectWorkItemPage>(key)?.items;
    expect(moved?.map((r) => r.id)).toEqual(['b', 'a', 'c']);
    expect(moved?.find((r) => r.id === 'a')).toMatchObject({ sectionId: 's2', position: 2.5 });

    restoreWorkLists(before);

    expect(queryClient.getQueryData<ProjectWorkItemPage>(key)?.items[0]).toMatchObject({
      id: 'a',
      sectionId: 's1',
      position: 1,
    });
  });

  it('puts a row dropped at the top of a column before the first card', () => {
    queryClient.setQueryData(key, page([row('a', 5), row('b', 2, { sectionId: 's2' })]));

    moveInWorkLists(WS, PROJECT, 'a', 's2', null);

    expect(queryClient.getQueryData<ProjectWorkItemPage>(key)?.items).toEqual([
      expect.objectContaining({ id: 'a', sectionId: 's2', position: 1 }),
      expect.objectContaining({ id: 'b' }),
    ]);
  });
});
