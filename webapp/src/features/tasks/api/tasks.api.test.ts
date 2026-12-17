import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ALL_PAGES_CAP, tasksApi } from './tasks.api';

const getPaginated = vi.fn();

vi.mock('@/lib/api/client', () => ({
  apiClient: { getPaginated: (...args: unknown[]) => getPaginated(...args) },
}));

/** A server holding `total` tasks, answering each page as the API does. */
function serve(total: number) {
  getPaginated.mockImplementation(
    (_url: string, { params }: { params: { page: number; limit: number } }) => {
      const start = (params.page - 1) * params.limit;
      const items = Array.from({ length: Math.max(0, Math.min(params.limit, total - start)) }).map(
        (_, index) => ({ id: `t-${start + index}` }),
      );
      return Promise.resolve({
        items,
        meta: {
          page: params.page,
          limit: params.limit,
          total,
          totalPages: Math.ceil(total / params.limit),
          summary: { total, completed: 0, overdue: 0, unassigned: 0 },
        },
      });
    },
  );
}

const pagesAsked = () =>
  getPaginated.mock.calls.map((call) => (call[1] as { params: { page: number } }).params.page);

beforeEach(() => {
  getPaginated.mockReset();
});

describe('tasksApi.listAll', () => {
  it('gathers every page of the filter, not only the first hundred', async () => {
    // Customer Relations had 104 open tasks; four of them never showed.
    serve(104);

    const result = await tasksApi.listAll('ws-1', { assigneeId: 'me', includeSubtasks: true });

    expect(result.items).toHaveLength(104);
    expect(new Set(result.items.map((task) => task.id)).size).toBe(104);
    expect(result.meta.total).toBe(104);
    expect(pagesAsked()).toEqual([1, 2]);
    expect(getPaginated.mock.calls[1]?.[1]).toMatchObject({
      params: { assigneeId: 'me', includeSubtasks: true, page: 2, limit: 100 },
    });
  });

  it('asks once when one page holds it all', async () => {
    serve(3);

    expect((await tasksApi.listAll('ws-1')).items).toHaveLength(3);
    expect(pagesAsked()).toEqual([1]);
  });

  it('stops at the cap and leaves the total for the view to report', async () => {
    serve(ALL_PAGES_CAP + 250);

    const result = await tasksApi.listAll('ws-1');

    expect(result.items).toHaveLength(ALL_PAGES_CAP);
    expect(result.meta.total).toBe(ALL_PAGES_CAP + 250);
    expect(Math.max(...pagesAsked())).toBe(ALL_PAGES_CAP / 100);
  });
});
