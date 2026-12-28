import { TASK_PRIORITIES } from '@coretask/contracts';
import { TaskPriority } from '@prisma/client';
import type { Prisma, PrismaClient, PriorityDefinition } from '@prisma/client';

type Db = PrismaClient | Prisma.TransactionClient;

/** What a task's next priority depends on. */
interface PriorityHolder {
  workspaceId: string;
  priorityDefinitionId: string | null;
}

/** The columns a priority lives in. Absent means the column does not change. */
interface PriorityColumns {
  priority?: TaskPriority;
  priorityDefinitionId?: string | null;
}

/** `HIGH` → `high`, the slug its default definition is given. */
const slugOf = (priority: TaskPriority) => priority.toLowerCase().replaceAll('_', '-');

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

/**
 * Everything that changes on a task when its priority does.
 *
 * The counterpart of `statusColumns`, for the same reason: a task holds its
 * priority twice. My Tasks and the dashboard read the enum; the List, the
 * Board, exports and reports read the definition first. Writing one of them
 * left the other saying something else, which showed as a task created as High
 * with no priority, and as a priority nobody used that could not be deleted.
 *
 * `priorityId` is a definition's id or an enum name: a task with no definition
 * has its enum name handed out as the id, and whatever is handed out has to be
 * accepted back.
 */
export async function priorityColumns(
  db: Db,
  task: PriorityHolder,
  priorityId: string,
): Promise<PriorityColumns> {
  if (priorityId in TaskPriority) {
    const priority = priorityId as TaskPriority;

    return { priority, ...(await definitionFor(db, task, priority)) };
  }

  const definition = await db.priorityDefinition.findUnique({
    where: { id: priorityId },
    select: { slug: true, level: true },
  });
  // Left to the foreign key, which refuses an id that is not there.
  if (!definition) return { priorityDefinitionId: priorityId };

  return { priority: enumPriorityOf(definition), priorityDefinitionId: priorityId };
}

/**
 * The definition a task holds once its enum is set.
 *
 * A task without one stays without. One that already means the new priority
 * stays, whatever it is called. Otherwise the workspace's matching one, or
 * none — and the enum is then what everything shows.
 *
 * It stays even when it is archived, which a task restored after its priority
 * was deleted can hold. The enum has not changed, so neither has the priority:
 * a client sending back what it read must not rename Urgent to Critical. An
 * archived one is only never moved to.
 */
async function definitionFor(
  db: Db,
  task: PriorityHolder,
  priority: TaskPriority,
): Promise<{ priorityDefinitionId?: string | null }> {
  if (!task.priorityDefinitionId) return {};

  const select = { id: true, slug: true, level: true } as const;
  const current = await db.priorityDefinition.findUnique({
    where: { id: task.priorityDefinitionId },
    select,
  });
  if (current && enumPriorityOf(current) === priority) return {};

  const listed = await db.priorityDefinition.findMany({
    where: { workspaceId: task.workspaceId, isArchived: false },
    orderBy: { position: 'asc' },
    select,
  });
  const matching = listed.filter((row) => enumPriorityOf(row) === priority);
  const match = matching.find((row) => row.slug === slugOf(priority)) ?? matching[0];

  return { priorityDefinitionId: match?.id ?? null };
}
