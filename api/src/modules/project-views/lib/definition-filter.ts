import { FilterOperator, SystemField, TASK_PRIORITIES, TASK_STATUSES } from '@coretask/contracts';
import type { Prisma, PriorityDefinition, StatusDefinition } from '@prisma/client';
import { isUUID } from 'class-validator';

import { AppException } from '../../../common/exceptions/app.exception';
import { priorityNames, statusNames } from '../../automations/condition-names';
import { enumPriorityOf } from '../../tasks/task-priority';
import { enumStatusOf } from '../../tasks/task-status';

import type { FilterCondition } from './query-compiler';

/** The workspace's definitions, for a filter that names one by its id. */
export interface DefinitionLists {
  statuses: readonly Pick<
    StatusDefinition,
    'id' | 'slug' | 'category' | 'projectId' | 'isArchived'
  >[];
  priorities: readonly Pick<PriorityDefinition, 'id' | 'slug' | 'level' | 'isArchived'>[];
}

/** The two fields a task holds twice: as an enum, and as a definition when it has one. */
type DefinedField = typeof SystemField.STATUS | typeof SystemField.PRIORITY;

const ENUM_NAMES: Record<DefinedField, readonly string[]> = {
  status: TASK_STATUSES,
  priority: TASK_PRIORITIES,
};

const DEFINITION_COLUMN = {
  status: 'statusDefinitionId',
  priority: 'priorityDefinitionId',
} as const satisfies Record<DefinedField, keyof Prisma.TaskWhereInput>;

/** No task at all. An empty `OR` reads like one, and Prisma drops it when it is nested. */
const NOTHING: Prisma.TaskWhereInput = { id: { in: [] } };

export function isDefinedField(field: string): field is DefinedField {
  return field === SystemField.STATUS || field === SystemField.PRIORITY;
}

/** Whether a condition names something other than the enum's own values. */
export function namesDefinition({ field, value }: FilterCondition): boolean {
  return (
    isDefinedField(field) && valuesOf(value).some((entry) => !ENUM_NAMES[field].includes(entry))
  );
}

/**
 * A status or a priority, by either of its names.
 *
 * The filter offers the project's definitions, so that is what a view holds;
 * the API and older views use the enum's names. Nearly every task has only the
 * enum, so a definition matches the tasks that mean it as well as those that
 * point at it. What means what is `statusNames` and `priorityNames`, which a
 * rule's conditions go by: a rule and a filter that say "Status is Done" have
 * to agree on which tasks those are.
 */
export function compileDefined(
  field: DefinedField,
  { operator, value }: FilterCondition,
  definitions: DefinitionLists,
): Prisma.TaskWhereInput {
  switch (operator) {
    // The columns are required: a task always has one of each.
    case FilterOperator.IS_EMPTY:
      return NOTHING;
    case FilterOperator.IS_NOT_EMPTY:
      return {};
    case FilterOperator.EQUALS:
    case FilterOperator.IN: {
      const matches = matchesOf(field, value, definitions);
      return matches.length > 0 ? { OR: matches.map((match) => match.is) } : NOTHING;
    }
    case FilterOperator.NOT_EQUALS:
    case FilterOperator.NOT_IN:
      return { AND: matchesOf(field, value, definitions).map((match) => match.isNot) };
    default:
      throw AppException.badRequest(
        'BAD_REQUEST',
        `A ${field} is filtered by "is" or "is any of", or their opposites.`,
      );
  }
}

/**
 * Both ways of asking about one value.
 *
 * `isNot` is written out rather than wrapped in `NOT`. The definition is null on
 * most tasks, SQL calls "null is in this list" neither true nor false, and the
 * negation of that is not true either: they would drop out of both answers.
 */
interface Match {
  is: Prisma.TaskWhereInput;
  isNot: Prisma.TaskWhereInput;
}

function matchesOf(
  field: DefinedField,
  value: FilterCondition['value'],
  definitions: DefinitionLists,
): Match[] {
  return valuesOf(value).flatMap((entry) => {
    if (ENUM_NAMES[field].includes(entry)) return [byEnum(field, entry)];
    // A definition since deleted, or never this workspace's. No task has it,
    // and a saved view that names it should still open.
    if (isUUID(entry)) return byDefinition(field, entry, definitions);

    throw AppException.badRequest('BAD_REQUEST', `"${entry}" is not a ${field}.`);
  });
}

const byEnum = (field: DefinedField, name: string): Match => ({
  is: { [field]: name },
  isNot: { [field]: { not: name } },
});

function byDefinition(field: DefinedField, id: string, definitions: DefinitionLists): Match[] {
  return field === SystemField.STATUS
    ? matchDefinition(
        field,
        id,
        definitions.statuses,
        enumStatusOf,
        (status, statusDefinitionId, rows) => statusNames({ status, statusDefinitionId }, rows),
      )
    : matchDefinition(
        field,
        id,
        definitions.priorities,
        enumPriorityOf,
        (priority, priorityDefinitionId, rows) =>
          priorityNames({ priority, priorityDefinitionId }, rows),
      );
}

/**
 * The tasks a definition is a name for, put as columns can be asked.
 *
 * `namesOf` answers for one task, so it is asked about each definition a task
 * could hold, and about holding none.
 */
function matchDefinition<
  Name extends string,
  Row extends { id: string; projectId?: string | null },
>(
  field: DefinedField,
  id: string,
  rows: readonly Row[],
  enumOf: (row: Row) => Name,
  namesOf: (name: Name, definitionId: string | null, rows: Row[]) => string[],
): Match[] {
  const target = rows.find((row) => row.id === id);
  if (!target) return [];

  const name = enumOf(target);
  const list = rows.filter((row) => row.projectId === target.projectId);
  const sharing = rows.filter((row) => enumOf(row) === name);
  // What a task holds may be from another list: a project's, or the workspace's.
  const named = sharing.filter((row) =>
    namesOf(name, row.id, list.includes(row) ? list : [...list, row]).includes(id),
  );
  const { is, isNot } = byEnum(field, name);
  const column = DEFINITION_COLUMN[field];

  // Not the one the bare enum stands for, so only a definition can say it.
  if (!namesOf(name, null, list).includes(id)) {
    const ids = named.map((row) => row.id);
    return [
      {
        is: { ...is, [column]: { in: ids } },
        isNot: { OR: [isNot, { [column]: null }, { [column]: { notIn: ids } }] },
      },
    ];
  }

  // Every task of that enum value, less those whose definition is another's.
  const others = sharing.filter((row) => !named.includes(row)).map((row) => row.id);
  if (others.length === 0) return [{ is, isNot }];
  return [
    {
      is: { ...is, OR: [{ [column]: null }, { [column]: { notIn: others } }] },
      isNot: { OR: [isNot, { [column]: { in: others } }] },
    },
  ];
}

function valuesOf(value: FilterCondition['value']): string[] {
  if (value === null || value === undefined) return [];
  return Array.isArray(value) ? value.map(String) : [String(value)];
}
