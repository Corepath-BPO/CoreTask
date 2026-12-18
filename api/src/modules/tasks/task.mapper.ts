import { readRecurrence } from '@coretask/contracts';
import { TaskStatus } from '@coretask/contracts';
import type { Task, TaskDetail } from '@coretask/types';
import type { Prisma } from '@prisma/client';

import { taskTagsInclude, toTagRefs } from '../tags/tag.mapper';

const USER_SELECT = {
  id: true,
  name: true,
  email: true,
  avatarUrl: true,
  isServiceAccount: true,
} as const;

/**
 * Subtask rollups come from a filtered relation count. Prisma cannot alias two
 * differently-filtered counts on the same relation, so "completed" is counted
 * separately in the service and passed in.
 *
 * `archivedAt: null` matters: the count was unfiltered while the completed
 * count beside it was not, so archiving a subtask left every "2/5" in the app
 * claiming work that no longer exists. It only became obvious once a row could
 * be expanded and the rows underneath counted.
 */
export const taskInclude = {
  assignee: { select: USER_SELECT },
  team: { select: { id: true, name: true, color: true } },
  tags: taskTagsInclude,
  _count: {
    select: {
      subtasks: { where: { archivedAt: null } },
      // Live conversation and confirmed files: the bubble and clip a row shows.
      comments: { where: { deletedAt: null } },
      attachments: { where: { status: 'READY' } },
    },
  },
} satisfies Prisma.TaskInclude;

export type TaskWithRelations = Prisma.TaskGetPayload<{ include: typeof taskInclude }>;

/**
 * Whose subtask a row is, for the task list. A list that takes in subtasks
 * (My Tasks, where Asana shows a subtask assigned to you beside the rest of
 * your work) would otherwise show "Edit the custom field" with no word of
 * which of fifty properties it is for.
 */
export const taskListInclude = {
  ...taskInclude,
  parentTask: { select: { id: true, title: true } },
  parentTicket: { select: { id: true, title: true } },
  // Asana's Collaborators column, in the order they joined.
  followers: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { user: { select: USER_SELECT } },
  },
} satisfies Prisma.TaskInclude;

export type TaskListRow = Prisma.TaskGetPayload<{ include: typeof taskListInclude }>;

export function toTaskListDto(task: TaskListRow, completedSubtaskCount = 0): Task {
  return {
    ...toTaskDto(task, completedSubtaskCount),
    parent: task.parentTask ?? task.parentTicket ?? null,
    collaborators: task.followers.map((follower) => follower.user),
  };
}

export const taskDetailInclude = {
  ...taskInclude,
  createdBy: { select: USER_SELECT },
  project: { select: { id: true, name: true, key: true, color: true } },
  section: { select: { id: true, name: true } },
  parentTicket: { select: { id: true, key: true, title: true } },
  duplicateOf: { select: { id: true, title: true } },
  // Multi-homing: the other projects it is in, each with its section there.
  projectLinks: {
    orderBy: { addedAt: 'asc' },
    select: {
      project: { select: { id: true, name: true, key: true, color: true } },
      section: { select: { id: true, name: true } },
    },
  },
  subtasks: {
    where: { archivedAt: null },
    // The id as tiebreak, because rows written before positions were set all
    // share 0 — and ids are time-ordered, so a tie reads in creation order
    // instead of whatever order the database felt like.
    orderBy: [{ position: 'asc' }, { id: 'asc' }],
    include: taskInclude,
  },
} satisfies Prisma.TaskInclude;

export type TaskWithDetail = Prisma.TaskGetPayload<{ include: typeof taskDetailInclude }>;

export function toTaskDto(task: TaskWithRelations, completedSubtaskCount = 0): Task {
  return {
    id: task.id,
    workspaceId: task.workspaceId,
    projectId: task.projectId,
    sectionId: task.sectionId,
    parentTaskId: task.parentTaskId,
    parentTicketId: task.parentTicketId,
    title: task.title,
    description: task.description,
    status: task.status,
    priority: task.priority,
    position: task.position,
    startDate: task.startDate?.toISOString() ?? null,
    startAt: task.startAt?.toISOString() ?? null,
    dueDate: task.dueDate?.toISOString() ?? null,
    dueAt: task.dueAt?.toISOString() ?? null,
    completedAt: task.completedAt?.toISOString() ?? null,
    archivedAt: task.archivedAt?.toISOString() ?? null,
    estimatedMinutes: task.estimatedMinutes,
    recurrence: readRecurrence(task.recurrence),
    kind: task.kind,
    approvalStatus: task.approvalStatus,
    assigneeId: task.assigneeId,
    assignee: task.assignee,
    teamId: task.teamId,
    team: task.team,
    createdById: task.createdById,
    subtaskCount: task._count.subtasks,
    completedSubtaskCount,
    commentCount: task._count.comments,
    attachmentCount: task._count.attachments,
    tags: toTagRefs(task.tags),
    createdAt: task.createdAt.toISOString(),
    updatedAt: task.updatedAt.toISOString(),
  };
}

/**
 * `canSee` narrows the other projects to those the reader can open: being in
 * a private project is that project's business, even when the task is not.
 */
export function toTaskDetailDto(
  task: TaskWithDetail,
  canSee: (projectId: string) => boolean = () => true,
  /** Done subtasks under each subtask, for the ones that have their own. */
  completedBelow: ReadonlyMap<string, number> = new Map(),
): TaskDetail {
  const subtasks = task.subtasks.map((subtask) =>
    toTaskDto(subtask, completedBelow.get(subtask.id) ?? 0),
  );
  // A subtask that is a row of its parent's project is linked to its own
  // home: that link is where it sits there, and not another project.
  const homeRow = task.projectLinks.find((link) => link.project.id === task.projectId);

  return {
    ...toTaskDto(task, subtasks.filter((subtask) => subtask.status === TaskStatus.DONE).length),
    subtasks,
    project: task.project,
    section: homeRow ? homeRow.section : task.section,
    otherProjects: task.projectLinks
      .filter((link) => link !== homeRow && canSee(link.project.id))
      .map((link) => ({ project: link.project, section: link.section })),
    createdBy: task.createdBy,
    duplicateOf: task.duplicateOf,
    parentTicket: task.parentTicket,
  };
}
