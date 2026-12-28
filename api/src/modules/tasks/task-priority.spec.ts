import { DEFAULT_PRIORITY_DEFINITIONS } from '@coretask/contracts';

import { enumPriorityOf } from './task-priority';

describe('enumPriorityOf', () => {
  it('gives each default priority the enum value it was made from', () => {
    const mapped = DEFAULT_PRIORITY_DEFINITIONS.map(({ name, level }) => [
      name,
      enumPriorityOf({ slug: name.toLowerCase(), level }),
    ]);

    expect(mapped).toEqual([
      ['None', 'NONE'],
      ['Low', 'LOW'],
      ['Medium', 'MEDIUM'],
      ['High', 'HIGH'],
      ['Critical', 'CRITICAL'],
    ]);
  });

  it('reads a default by its slug, whatever level it was moved to', () => {
    expect(enumPriorityOf({ slug: 'high', level: 30 })).toBe('HIGH');
  });

  it('reads a renamed or added one by its level', () => {
    expect(enumPriorityOf({ slug: 'urgent', level: 3 })).toBe('HIGH');
    expect(enumPriorityOf({ slug: 'someday', level: 0 })).toBe('NONE');
    expect(enumPriorityOf({ slug: 'drop-everything', level: 100 })).toBe('CRITICAL');
  });
});
