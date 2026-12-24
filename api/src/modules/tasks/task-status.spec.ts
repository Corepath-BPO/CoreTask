import { DEFAULT_STATUS_DEFINITIONS } from '@coretask/contracts';

import { enumStatusOf } from './task-status';

describe('enumStatusOf', () => {
  it('gives each default status the enum value it was made from', () => {
    const mapped = DEFAULT_STATUS_DEFINITIONS.map((row) => [row.name, enumStatusOf(row)]);

    expect(mapped).toEqual([
      ['Backlog', 'BACKLOG'],
      ['To Do', 'TODO'],
      ['In Progress', 'IN_PROGRESS'],
      ['In Review', 'IN_REVIEW'],
      // No enum value of its own: held up is the nearest there is.
      ['Waiting', 'BLOCKED'],
      ['Blocked', 'BLOCKED'],
      ['Done', 'DONE'],
      ['Cancelled', 'CANCELLED'],
    ]);
  });

  it.each([
    ['NOT_STARTED', 'TODO'],
    ['ACTIVE', 'IN_PROGRESS'],
    ['BLOCKED', 'BLOCKED'],
    ['COMPLETED', 'DONE'],
    ['CANCELLED', 'CANCELLED'],
    ['ARCHIVED', 'CANCELLED'],
  ] as const)('reads a status of a project’s own by its category: %s', (category, expected) => {
    expect(enumStatusOf({ slug: 'our-own-name', category })).toBe(expected);
  });

  it('believes the category over a name that says otherwise', () => {
    expect(enumStatusOf({ slug: 'done', category: 'ACTIVE' })).toBe('IN_PROGRESS');
    expect(enumStatusOf({ slug: 'todo', category: 'COMPLETED' })).toBe('DONE');
  });
});
