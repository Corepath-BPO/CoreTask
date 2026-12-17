import type { ProjectWorkItem, ProjectWorkItemPage } from '@coretask/types';
import { matchQuery, type InvalidateQueryFilters, type QueryKey } from '@tanstack/react-query';

import { queryClient, queryKeys } from './query-client';

/*
 * What a change to a task or ticket can alter on screen, and how to refresh it.
 *
 * Every edit used to refresh four families wholesale: `tasks`, `work-items`,
 * `project-views` and `projects`. Under those prefixes sit the saved views, the
 * field metadata, the field catalogue, the starred list, the roster and the
 * project's settings, none of which a task edit changes, so one assignment
 * cost five requests where two were needed. On production, a quarter of a
 * second from the server, each of those is felt.
 */

const inWorkspace = (key: QueryKey, family: string, workspaceId: string | undefined) =>
  key[0] === family && (workspaceId === undefined || key[1] === workspaceId);

/**
 * The rows of one project, or of every project, and the counts drawn from them:
 * the List, Board, Calendar, Timeline and Dashboard, the older list endpoint's
 * rows and expanded subtasks, and the project's task counts in its header and
 * on the project cards.
 */
export function projectWorkFilters(
  workspaceId?: string,
  projectId?: string,
): InvalidateQueryFilters[] {
  return [
    {
      queryKey:
        workspaceId && projectId
          ? queryKeys.workItems.all(workspaceId, projectId)
          : workspaceId
            ? ['work-items', workspaceId]
            : ['work-items'],
    },
    {
      predicate: ({ queryKey: key }) =>
        inWorkspace(key, 'project-views', workspaceId) &&
        (projectId === undefined || key[2] === projectId) &&
        (key[3] === 'tasks' || key[3] === 'subtasks'),
    },
    {
      predicate: ({ queryKey: key }) =>
        inWorkspace(key, 'projects', workspaceId) &&
        (key[2] === 'list' ||
          (key[2] === 'detail' && (projectId === undefined || key[3] === projectId))),
    },
  ];
}

/** The task panel, My Tasks and the workspace's task lists. */
export function taskFilters(workspaceId?: string): InvalidateQueryFilters[] {
  return [{ queryKey: workspaceId ? queryKeys.tasks.all(workspaceId) : ['tasks'] }];
}

/** Both of the above: everything a task or ticket edit can change. */
export function workChangeFilters(workspaceId?: string, projectId?: string) {
  return [...projectWorkFilters(workspaceId, projectId), ...taskFilters(workspaceId)];
}

/**
 * Refreshes after this tab's own write, at once.
 *
 * Returns the promise for a caller that has a reason to wait, but the
 * mutations do not: holding a dialog open, or a cell on its old value, until
 * every list behind it has been read again is what made an edit feel slow.
 */
export function refreshWork(filters: InvalidateQueryFilters[]): Promise<unknown> {
  return Promise.all(filters.map((filter) => queryClient.invalidateQueries(filter)));
}

/** How long a burst of events about one change is gathered before refetching. */
export const REFRESH_COALESCE_MS = 75;

let gathered: InvalidateQueryFilters[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function flush() {
  flushTimer = null;
  const batch = gathered;
  gathered = [];

  // One read per query however many events named it; only what is on screen.
  void queryClient.refetchQueries({
    type: 'active',
    predicate: (query) => batch.some((filter) => matchQuery(filter, query)),
  });
}

/**
 * Refreshes after somebody else's change, once per burst.
 *
 * One write arrives as several events: `work-item:updated` in the project's
 * room, the older `task:updated` beside it, an automation's own a moment
 * later. Each used to refetch everything at once, and a refetch that starts
 * while the last one is still in flight cancels and repeats it, so three
 * events cost three times the reads and the server answered all of them more
 * slowly. Marked stale now, so nothing reads the old answer as fresh;
 * refetched once the burst is over.
 */
export function refreshSoon(filters: InvalidateQueryFilters[]): void {
  for (const filter of filters) {
    void queryClient.invalidateQueries({ ...filter, refetchType: 'none' });
  }
  gathered.push(...filters);
  flushTimer ??= setTimeout(flush, REFRESH_COALESCE_MS);
}

/* ------------------------------------------------------------------------ */

const listPrefix = (workspaceId: string, projectId: string) =>
  [...queryKeys.workItems.all(workspaceId, projectId), 'list'] as const;

/** Whether a cached list's query reorders or narrows the rows. */
function isPlainList(key: QueryKey): boolean {
  const query = (key[4] ?? {}) as Record<string, unknown>;
  const narrowed = (value: unknown) =>
    Array.isArray(value) ? value.length > 0 : value !== undefined && value !== null && value !== '';
  return !['search', 'filters', 'sorts', 'groupBy', 'types', 'showCompleted'].some((field) =>
    narrowed(query[field]),
  );
}

const byPosition = (a: ProjectWorkItem, b: ProjectWorkItem) =>
  a.position !== b.position ? a.position - b.position : a.id.localeCompare(b.id);

/**
 * Writes the server's answer for one item into every cached list of the
 * project, so the change shows the moment the request returns rather than
 * after the whole list has been read again.
 *
 * A row already there is replaced. A new one is placed only in a list whose
 * order is the plain one — by position — and only inside the page it would
 * fall in; a filtered or sorted list has its own idea of where, or whether,
 * the row belongs, and gets it from the refetch that follows.
 */
export function placeWorkItem(workspaceId: string, projectId: string, item: ProjectWorkItem) {
  for (const [key, page] of queryClient.getQueriesData<ProjectWorkItemPage>({
    queryKey: listPrefix(workspaceId, projectId),
  })) {
    if (!page?.items) continue;

    const at = page.items.findIndex((row) => row.id === item.id);
    if (at !== -1) {
      queryClient.setQueryData<ProjectWorkItemPage>(key, {
        ...page,
        items: page.items.map((row, index) => (index === at ? { ...row, ...item } : row)),
      });
      continue;
    }

    if (!isPlainList(key) || item.parentId) continue;
    const last = page.items[page.items.length - 1];
    if (page.nextCursor && last && byPosition(item, last) > 0) continue;
    queryClient.setQueryData<ProjectWorkItemPage>(key, {
      ...page,
      items: [...page.items, item].sort(byPosition),
    });
  }
}

/**
 * Puts a dragged row where it was dropped, before the server has answered.
 *
 * Without it the card went back to its old column for as long as the move and
 * the refetch after it took — three seconds on production — and then jumped.
 * The position is only for drawing: halfway between its new neighbours, which
 * is where the server will put it give or take a renumbering. The answer
 * replaces it when it comes.
 */
export function moveInWorkLists(
  workspaceId: string,
  projectId: string,
  workItemId: string,
  sectionId: string | null,
  afterId: string | null | undefined,
) {
  for (const [key, page] of queryClient.getQueriesData<ProjectWorkItemPage>({
    queryKey: listPrefix(workspaceId, projectId),
  })) {
    const moving = page?.items?.find((row) => row.id === workItemId);
    if (!page || !moving) continue;

    const siblings = page.items
      .filter((row) => row.id !== workItemId && row.sectionId === sectionId && !row.parentId)
      .sort(byPosition);
    const at = afterId ? siblings.findIndex((row) => row.id === afterId) : -1;
    const before = at === -1 ? undefined : siblings[at];
    const after = siblings[at + 1];
    const position =
      before && after
        ? (before.position + after.position) / 2
        : before
          ? before.position + 1
          : after
            ? after.position - 1
            : 0;

    const items = page.items.map((row) =>
      row.id === workItemId ? { ...row, sectionId, position } : row,
    );
    queryClient.setQueryData<ProjectWorkItemPage>(key, {
      ...page,
      items: isPlainList(key) ? items.sort(byPosition) : items,
    });
  }
}

/** The cached lists of one project as they are now, to put back on failure. */
export function snapshotWorkLists(workspaceId: string, projectId: string) {
  return queryClient.getQueriesData<ProjectWorkItemPage>({
    queryKey: listPrefix(workspaceId, projectId),
  });
}

export function restoreWorkLists(snapshot: ReturnType<typeof snapshotWorkLists>) {
  for (const [key, page] of snapshot) queryClient.setQueryData(key, page);
}
