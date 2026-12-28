import { TASK_PRIORITIES } from '@coretask/contracts';
import type { PriorityDefinition, StatusDefinition, Task, TaskPriority } from '@prisma/client';

import type { PrismaService } from '../../database/prisma.service';
import { enumStatusOf } from '../tasks/task-status';

/**
 * A task's status and priority under every name a condition may hold for them.
 *
 * The builder offers the workspace's definitions, so a condition stores a
 * definition's id; rules from before definitions store the enum's name, and
 * live ones still do. A task is no more settled: it may have a definition, or
 * only the enum. Comparing one spelling with the other as text is how
 * "Status is Done" came to be false on every task that was done.
 *
 * So the runner compares by membership: these are all the names, and a
 * condition holds when the one it stores is among them.
 */
export interface ConditionNames {
  status: string[];
  priority: string[];
}

/** What a definition is matched on, whichever kind it is. */
interface Definition {
  id: string;
  slug: string;
  /** Whose list it is on: a project's, or none for the workspace's. */
  projectId?: string | null;
  isArchived: boolean;
}

type StatusRow = Pick<StatusDefinition, 'id' | 'slug' | 'category' | 'projectId' | 'isArchived'>;
type PriorityRow = Pick<PriorityDefinition, 'id' | 'slug' | 'level' | 'isArchived'>;

/** `IN_PROGRESS` → `in-progress`, the slug its default definition is given. */
const slugOf = (name: string) => name.toLowerCase().replaceAll('_', '-');

/**
 * The enum value a defined priority amounts to.
 *
 * By slug where the workspace kept a default one, since that is the word both
 * show. A renamed or added one goes by its level, which the defaults number in
 * the enum's own order; anything past the last is as high as the enum goes.
 */
export function enumPriorityOf({
  slug,
  level,
}: Pick<PriorityDefinition, 'slug' | 'level'>): TaskPriority {
  return (
    TASK_PRIORITIES.find((priority) => slugOf(priority) === slug) ??
    (TASK_PRIORITIES[Math.min(level, TASK_PRIORITIES.length - 1)] as TaskPriority)
  );
}

/** The names a task's status answers to, for a condition to look among. */
export function statusNames(
  task: Pick<Task, 'status' | 'statusDefinitionId'>,
  definitions: readonly StatusRow[],
): string[] {
  return namesOf(task.status, task.statusDefinitionId, definitions, enumStatusOf);
}

/** The same for its priority, whose definitions are all the workspace's. */
export function priorityNames(
  task: Pick<Task, 'priority' | 'priorityDefinitionId'>,
  definitions: readonly PriorityRow[],
): string[] {
  return namesOf(task.priority, task.priorityDefinitionId, definitions, enumPriorityOf);
}

/**
 * The enum name, and one definition from each list.
 *
 * The enum decides, because it is what the List and the task show. A few paths
 * still write only the definition — a section's default status is one — and
 * where the two disagree a rule should go by what a person sees.
 *
 * Where they agree the definition says more. Waiting and Blocked are one value
 * to the enum, so a task has one definition per list rather than every one
 * that means the same: its own, or else the one its enum value is named for.
 */
function namesOf<Name extends string, Row extends Definition>(
  name: Name,
  definitionId: string | null,
  definitions: readonly Row[],
  meaning: (row: Row) => Name,
): string[] {
  const same = definitions.filter((row) => meaning(row) === name);
  const own = same.find((row) => row.id === definitionId);
  const lists = new Set(same.map((row) => row.projectId));

  const ids = [...lists].flatMap((projectId) => {
    if (own && own.projectId === projectId) return [own.id];

    const listed = same.filter((row) => row.projectId === projectId && !row.isArchived);
    const match =
      listed.find((row) => row.slug === own?.slug) ??
      listed.find((row) => row.slug === slugOf(name)) ??
      listed[0];

    return match ? [match.id] : [];
  });

  return [name, ...ids];
}

/**
 * The names for one task, read once with it so that no condition reaches for
 * the database mid-walk.
 *
 * `projectIds` are the projects whose rules will ask: a condition holds a
 * status from its project's own list, or from the workspace's.
 */
export async function conditionNames(
  prisma: PrismaService,
  task: Task,
  projectIds: readonly string[],
): Promise<ConditionNames> {
  const [statuses, priorities] = await Promise.all([
    prisma.statusDefinition.findMany({
      where: {
        workspaceId: task.workspaceId,
        OR: [
          { projectId: null },
          { projectId: { in: [...projectIds] } },
          // Its own may be from the list of another project it lives in.
          ...(task.statusDefinitionId ? [{ id: task.statusDefinitionId }] : []),
        ],
      },
      orderBy: { position: 'asc' },
      select: { id: true, slug: true, category: true, projectId: true, isArchived: true },
    }),
    prisma.priorityDefinition.findMany({
      where: { workspaceId: task.workspaceId },
      orderBy: { position: 'asc' },
      select: { id: true, slug: true, level: true, isArchived: true },
    }),
  ]);

  return { status: statusNames(task, statuses), priority: priorityNames(task, priorities) };
}
