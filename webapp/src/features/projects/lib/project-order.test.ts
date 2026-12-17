import { describe, expect, it } from 'vitest';

import { reorderProjects, sortProjects } from './project-order';

/** `updatedAt` from a day of December, so "newer" reads at a glance. */
const project = (id: string, day: number) => ({
  id,
  updatedAt: `2026-12-${String(day).padStart(2, '0')}T12:00:00.000Z`,
});

const a = project('a', 1);
const b = project('b', 2);
const c = project('c', 3);
const d = project('d', 4);
const all = [a, b, c, d];

const ids = (list: { id: string }[]) => list.map((entry) => entry.id);

describe('sortProjects', () => {
  it('sorts by last modified, either way', () => {
    expect(ids(sortProjects(all, 'updated-desc', []))).toEqual(['d', 'c', 'b', 'a']);
    expect(ids(sortProjects(all, 'updated-asc', ['a', 'b']))).toEqual(['a', 'b', 'c', 'd']);
  });

  it('follows the saved order, with projects not yet placed first, newest first', () => {
    expect(ids(sortProjects(all, 'custom', ['b', 'a']))).toEqual(['d', 'c', 'b', 'a']);
    expect(ids(sortProjects(all, 'custom', ['a', 'c', 'b', 'd']))).toEqual(['a', 'c', 'b', 'd']);
  });

  it('ignores saved ids the list does not hold', () => {
    expect(ids(sortProjects([a, b], 'custom', ['gone', 'b', 'a']))).toEqual(['b', 'a']);
  });
});

describe('reorderProjects', () => {
  const visible = (sort: 'custom' | 'updated-desc', order: string[]) =>
    ids(sortProjects(all, sort, order));

  it('drops a row before the one it lands on when moving up', () => {
    const order = ['a', 'b', 'c', 'd'];
    expect(
      reorderProjects({
        projects: all,
        visibleIds: visible('custom', order),
        sort: 'custom',
        order,
        activeId: 'd',
        overId: 'b',
      }),
    ).toEqual(['a', 'd', 'b', 'c']);
  });

  it('drops a row after the one it lands on when moving down', () => {
    const order = ['a', 'b', 'c', 'd'];
    expect(
      reorderProjects({
        projects: all,
        visibleIds: visible('custom', order),
        sort: 'custom',
        order,
        activeId: 'a',
        overId: 'c',
      }),
    ).toEqual(['b', 'c', 'a', 'd']);
  });

  it('starts from last modified the first time, saving every row in that order', () => {
    expect(
      reorderProjects({
        projects: all,
        visibleIds: visible('updated-desc', []),
        sort: 'updated-desc',
        order: [],
        activeId: 'a',
        overId: 'd',
      }),
    ).toEqual(['a', 'd', 'c', 'b']);
  });

  it('places projects not yet ordered where they show, above the saved ones', () => {
    // c and d are new: they show first, newest first, and keep that place.
    expect(
      reorderProjects({
        projects: all,
        visibleIds: visible('custom', ['a', 'b']),
        sort: 'custom',
        order: ['a', 'b'],
        activeId: 'b',
        overId: 'a',
      }),
    ).toEqual(['d', 'c', 'b', 'a']);
  });

  it('keeps projects hidden by a filter where they were', () => {
    // The list holds a, c and d; "x" belongs to another team and is saved
    // between them. Only the rows on screen move.
    const order = ['a', 'x', 'c', 'd'];
    const projects = [a, c, d];
    expect(
      reorderProjects({
        projects,
        visibleIds: ['a', 'd'],
        sort: 'custom',
        order,
        activeId: 'd',
        overId: 'a',
      }),
    ).toEqual(['d', 'a', 'x', 'c']);
  });

  it('keeps hidden saved projects when switching from last modified', () => {
    expect(
      reorderProjects({
        projects: [a, b],
        visibleIds: ['b', 'a'],
        sort: 'updated-desc',
        order: ['x', 'a', 'b'],
        activeId: 'a',
        overId: 'b',
      }),
    ).toEqual(['a', 'b', 'x']);
  });

  it('returns null for a drop that changes nothing', () => {
    const order = ['a', 'b'];
    const base = { projects: [a, b], visibleIds: ['a', 'b'], sort: 'custom' as const, order };
    expect(reorderProjects({ ...base, activeId: 'a', overId: 'a' })).toBeNull();
    expect(reorderProjects({ ...base, activeId: 'a', overId: 'missing' })).toBeNull();
  });
});
