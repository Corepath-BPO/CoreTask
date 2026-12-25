import { StatusCategory, TaskStatus } from '@prisma/client';
import type { Prisma, PrismaClient, StatusDefinition } from '@prisma/client';

type Db = PrismaClient | Prisma.TransactionClient;

/** What a task's next status depends on. */
interface StatusHolder {
  workspaceId: string;
  projectId: string | null;
  statusDefinitionId: string | null;
  completedAt: Date | null;
}

/** The columns a status lives in. Absent means the column does not change. */
interface StatusColumns {
  status?: TaskStatus;
  statusDefinitionId?: string | null;
  completedAt?: Date | null;
}

/** The enum values each category covers, the one to fall back on first. */
const CATEGORY_STATUSES: Record<StatusCategory, readonly [TaskStatus, ...TaskStatus[]]> = {
  [StatusCategory.NOT_STARTED]: [TaskStatus.TODO, TaskStatus.BACKLOG],
  [StatusCategory.ACTIVE]: [TaskStatus.IN_PROGRESS, TaskStatus.IN_REVIEW],
  [StatusCategory.BLOCKED]: [TaskStatus.BLOCKED],
  [StatusCategory.COMPLETED]: [TaskStatus.DONE],
  [StatusCategory.CANCELLED]: [TaskStatus.CANCELLED],
  // Closed without being finished, which only COMPLETED means.
  [StatusCategory.ARCHIVED]: [TaskStatus.CANCELLED],
};

/** `IN_PROGRESS` → `in-progress`, the slug its default definition is given. */
const slugOf = (status: TaskStatus) => status.toLowerCase().replaceAll('_', '-');

/**
 * The enum value a defined status amounts to.
 *
 * By slug where the workspace kept a default one, and by category otherwise.
 * The category has the last word: a "Done" somebody made an active status is
 * not done.
 */
export function enumStatusOf({
  slug,
  category,
}: Pick<StatusDefinition, 'slug' | 'category'>): TaskStatus {
  const statuses = CATEGORY_STATUSES[category];

  return statuses.find((status) => slugOf(status) === slug) ?? statuses[0];
}

/**
 * Everything that changes on a task when its status does.
 *
 * A task holds its status twice — the `status` enum and, where one was chosen,
 * a definition — and `completedAt` beside them. The List and a project's
 * progress read the enum; exports, reports and sorting read the definition
 * first; the dashboard and `TASK_COMPLETED` read `completedAt`. A path that
 * chooses a status goes through here because writing only some of them is how a
 * task a rule had closed still showed as To do in the List.
 *
 * `statusId` is a definition's id or an enum name: a task with no definition
 * has its enum name handed out as the id, and whatever is handed out has to be
 * accepted back.
 */
export async function statusColumns(
  db: Db,
  task: StatusHolder,
  statusId: string,
): Promise<StatusColumns> {
  if (statusId in TaskStatus) {
    const status = statusId as TaskStatus;

    return {
      status,
      ...(await definitionFor(db, task, status)),
      ...completion(status, task.completedAt),
    };
  }

  const definition = await db.statusDefinition.findUnique({
    where: { id: statusId },
    select: { slug: true, category: true },
  });
  // Left to the foreign key, which refuses an id that is not there.
  if (!definition) return { statusDefinitionId: statusId };

  const status = enumStatusOf(definition);

  return {
    status,
    statusDefinitionId: statusId,
    ...completion(status, task.completedAt),
  };
}

/**
 * Stamped once on the way in and cleared on the way out, so the time means the
 * moment the task was finished rather than the last time its status was saved.
 */
function completion(status: TaskStatus, completedAt: Date | null): { completedAt?: Date | null } {
  const done = status === TaskStatus.DONE;

  if (done && completedAt === null) return { completedAt: new Date() };
  if (!done && completedAt !== null) return { completedAt: null };

  return {};
}

/**
 * The definition a task holds once its enum is set.
 *
 * A task without one stays without. One that already means the new status
 * stays, whatever it is called. Otherwise the matching status from the list the
 * task's project uses, or none — and the enum is then what everything shows.
 */
async function definitionFor(
  db: Db,
  task: StatusHolder,
  status: TaskStatus,
): Promise<{ statusDefinitionId?: string | null }> {
  if (!task.statusDefinitionId) return {};

  const select = { id: true, slug: true, category: true } as const;
  const current = await db.statusDefinition.findUnique({
    where: { id: task.statusDefinitionId },
    select,
  });
  if (current && enumStatusOf(current) === status) return {};

  const listed = (projectId: string | null) =>
    db.statusDefinition.findMany({
      where: { workspaceId: task.workspaceId, projectId, isArchived: false },
      orderBy: { position: 'asc' },
      select,
    });
  // The project's own when it has any, the workspace's when it does not.
  const own = task.projectId ? await listed(task.projectId) : [];
  const matching = (own.length > 0 ? own : await listed(null)).filter(
    (row) => enumStatusOf(row) === status,
  );
  const match = matching.find((row) => row.slug === slugOf(status)) ?? matching[0];

  return { statusDefinitionId: match?.id ?? null };
}
