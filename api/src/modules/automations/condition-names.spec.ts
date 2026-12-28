import { enumPriorityOf, priorityNames, statusNames } from './condition-names';

/**
 * Which definitions a task answers to.
 *
 * The runner's end-to-end tests cover a condition holding or not; these cover
 * the choice behind it, where a list has been renamed, added to or archived.
 */
describe('the names a condition may hold', () => {
  const status = (
    id: string,
    slug: string,
    category: Parameters<typeof statusNames>[1][number]['category'],
    more: { projectId?: string; isArchived?: boolean } = {},
  ) => ({ id, slug, category, projectId: null, isArchived: false, ...more });

  const priority = (id: string, slug: string, level: number, isArchived = false) => ({
    id,
    slug,
    level,
    isArchived,
  });

  describe('of a status', () => {
    const workspace = [
      status('todo', 'todo', 'NOT_STARTED'),
      status('waiting', 'waiting', 'BLOCKED'),
      status('blocked', 'blocked', 'BLOCKED'),
      status('done', 'done', 'COMPLETED'),
    ];

    it('takes the definition its enum value is named for, not one like it', () => {
      expect(statusNames({ status: 'BLOCKED', statusDefinitionId: null }, workspace)).toEqual([
        'BLOCKED',
        'blocked',
      ]);
    });

    it('takes its own definition where that says the same as the enum', () => {
      expect(statusNames({ status: 'BLOCKED', statusDefinitionId: 'waiting' }, workspace)).toEqual([
        'BLOCKED',
        'waiting',
      ]);
    });

    it('goes by the enum where the two disagree', () => {
      expect(statusNames({ status: 'TODO', statusDefinitionId: 'done' }, workspace)).toEqual([
        'TODO',
        'todo',
      ]);
    });

    it('takes one from each list, the same-named one first', () => {
      const listed = [
        ...workspace,
        status('own-signed-off', 'signed-off', 'COMPLETED', { projectId: 'project-1' }),
        status('own-done', 'done', 'COMPLETED', { projectId: 'project-1' }),
        status('other-waiting', 'waiting', 'BLOCKED', { projectId: 'project-2' }),
        status('other-blocked', 'blocked', 'BLOCKED', { projectId: 'project-2' }),
      ];

      expect(statusNames({ status: 'DONE', statusDefinitionId: null }, listed)).toEqual([
        'DONE',
        'done',
        'own-done',
      ]);
      expect(statusNames({ status: 'DONE', statusDefinitionId: 'own-signed-off' }, listed)).toEqual(
        ['DONE', 'done', 'own-signed-off'],
      );
      expect(
        statusNames({ status: 'BLOCKED', statusDefinitionId: 'other-waiting' }, listed),
      ).toEqual(['BLOCKED', 'waiting', 'other-waiting']);
    });

    it('passes over an archived definition unless the task still has it', () => {
      const listed = [
        status('done', 'done', 'COMPLETED', { isArchived: true }),
        status('finished', 'finished', 'COMPLETED'),
      ];

      expect(statusNames({ status: 'DONE', statusDefinitionId: null }, listed)).toEqual([
        'DONE',
        'finished',
      ]);
      expect(statusNames({ status: 'DONE', statusDefinitionId: 'done' }, listed)).toEqual([
        'DONE',
        'done',
      ]);
    });

    it('is the enum alone in a workspace with no definitions', () => {
      expect(statusNames({ status: 'DONE', statusDefinitionId: null }, [])).toEqual(['DONE']);
    });
  });

  describe('of a priority', () => {
    it('reads a default by its slug, whatever level it was moved to', () => {
      expect(enumPriorityOf({ slug: 'high', level: 30 })).toBe('HIGH');
    });

    it('reads a renamed or added one by its level', () => {
      expect(enumPriorityOf({ slug: 'urgent', level: 3 })).toBe('HIGH');
      expect(enumPriorityOf({ slug: 'someday', level: 0 })).toBe('NONE');
      expect(enumPriorityOf({ slug: 'drop-everything', level: 100 })).toBe('CRITICAL');
    });

    it('names a task by its own definition, or the one its enum is named for', () => {
      const listed = [
        priority('low', 'low', 1),
        priority('elevated', 'elevated', 3),
        priority('high', 'high', 3),
      ];

      expect(priorityNames({ priority: 'HIGH', priorityDefinitionId: null }, listed)).toEqual([
        'HIGH',
        'high',
      ]);
      expect(priorityNames({ priority: 'HIGH', priorityDefinitionId: 'elevated' }, listed)).toEqual(
        ['HIGH', 'elevated'],
      );
      expect(priorityNames({ priority: 'HIGH', priorityDefinitionId: 'low' }, listed)).toEqual([
        'HIGH',
        'high',
      ]);
    });
  });
});
