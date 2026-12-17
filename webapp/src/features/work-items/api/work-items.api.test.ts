import type { ProjectWorkItem } from '@coretask/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/lib/api/client', () => ({ apiClient: { get } }));

import { workItemsApi } from './work-items.api';

const row = (id: string, title = id) => ({ id, title }) as ProjectWorkItem;
const sent = () => get.mock.calls.map(([, options]) => (options as { params: unknown }).params);

describe('workItemsApi.listAll', () => {
  beforeEach(() => get.mockReset());

  it('is one request when the project fits on a page', async () => {
    get.mockResolvedValueOnce({ items: [row('a')], nextCursor: null });

    const page = await workItemsApi.listAll('ws', 'p');

    expect(page).toEqual({ items: [row('a')], nextCursor: null });
    expect(sent()).toEqual([{ limit: '500' }]);
  });

  it('follows the cursor to the end, with the view settings on every page', async () => {
    get
      .mockResolvedValueOnce({ items: [row('a'), row('b')], nextCursor: '2.b' })
      .mockResolvedValueOnce({ items: [row('c')], nextCursor: '3.c' })
      .mockResolvedValueOnce({ items: [row('d')], nextCursor: null });

    const page = await workItemsApi.listAll('ws', 'p', { groupBy: 'assigneeId' });

    expect(page.items.map((item) => item.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(page.nextCursor).toBeNull();
    expect(sent()).toEqual([
      { limit: '500', groupBy: 'assigneeId' },
      { limit: '500', groupBy: 'assigneeId', cursor: '2.b' },
      { limit: '500', groupBy: 'assigneeId', cursor: '3.c' },
    ]);
  });

  it('keeps one copy of a row sent twice, the later one', async () => {
    get
      .mockResolvedValueOnce({ items: [row('a'), row('b', 'old')], nextCursor: '2.b' })
      .mockResolvedValueOnce({ items: [row('b', 'new'), row('c')], nextCursor: null });

    const page = await workItemsApi.listAll('ws', 'p');

    expect(page.items).toEqual([row('a'), row('b', 'new'), row('c')]);
  });

  it('fails whole rather than passing off some of the project as all of it', async () => {
    get
      .mockResolvedValueOnce({ items: [row('a')], nextCursor: '1.a' })
      .mockRejectedValueOnce(new Error('offline'));

    await expect(workItemsApi.listAll('ws', 'p')).rejects.toThrow('offline');
  });
});
