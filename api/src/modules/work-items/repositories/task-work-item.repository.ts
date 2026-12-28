import { taskKindForWorkItemType } from '@coretask/contracts';
import type {
  CreateWorkItemPayload,
  ProjectWorkItem,
  ProjectWorkItemQuery,
  UpdateWorkItemPayload,
} from '@coretask/types';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AppException } from '../../../common/exceptions/app.exception';
import { normalizeRichText } from '../../../common/utils/rich-text.util';
import { initialSchedule, resolveSchedule } from '../../../common/utils/schedule.util';
import { PrismaService } from '../../../database/prisma.service';
import { priorityColumns } from '../../tasks/task-priority';
import { statusColumns } from '../../tasks/task-status';
import { descendantIds } from '../../tasks/task-tree';
import { taskToWorkItem, workItemTaskInclude } from '../lib/work-item.mapper';

type TaskRow = Prisma.TaskGetPayload<{ include: typeof workItemTaskInclude }>;

/**
 * The task half of a work item.
 *
 * Everything that knows a work item might be a `Task` lives here. The service
 * above decides *what* happens; this decides which columns move — which is what
 * keeps the shared layer from slowly growing a `if (type === TASK)` in every
 * method.
 */
@Injectable()
export class TaskWorkItemRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The ids of every row that matches.
   *
   * Predicates stay here, in Prisma; only the ordering goes to SQL, over this
   * allowlist. Not capped: a cap here drops rows no later page can reach, and
   * nothing tells the reader they exist. Ids only, so a project of thousands
   * is a small read; the rows themselves are fetched a page at a time.
   */
  async listIds(
    workspaceId: string,
    projectId: string,
    query: ProjectWorkItemQuery,
    filters: readonly Prisma.TaskWhereInput[],
  ): Promise<string[]> {
    const rows = await this.prisma.task.findMany({
      where: this.buildWhere(workspaceId, projectId, query, filters),
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  /** Full rows for ids already ordered, returned in that order. */
  async hydrate(ids: readonly string[]): Promise<TaskRow[]> {
    if (ids.length === 0) return [];
    const rows = await this.prisma.task.findMany({
      where: { id: { in: [...ids] } },
      include: workItemTaskInclude,
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    return ids.map((id) => byId.get(id)).filter((row): row is TaskRow => row !== undefined);
  }

  /**
   * The one `where` for reading a project's rows.
   */
  private buildWhere(
    workspaceId: string,
    projectId: string,
    query: ProjectWorkItemQuery,
    filters: readonly Prisma.TaskWhereInput[],
  ): Prisma.TaskWhereInput {
    return {
      workspaceId,
      // The top-level tasks whose home this is, and the tasks linked in —
      // multi-homing — each read in this project's place for it. Subtasks
      // come when a row is expanded, except one that is in the project
      // itself, as Asana's subtasks can be: its link is its row here, its
      // parent's project included, and it stays under its parent as well.
      OR: [{ projectId, parentTaskId: null }, { projectLinks: { some: { projectId } } }],
      parentTicketId: null,
      ...(query.includeArchived ? {} : { archivedAt: null }),
      ...(query.showCompleted === false ? { completedAt: null } : {}),
      ...(query.search
        ? { title: { contains: query.search, mode: Prisma.QueryMode.insensitive } }
        : {}),
      // AND rather than spreading: two conditions on the same field would
      // otherwise overwrite each other and silently drop a filter. A section
      // is the home's column or, for a linked task, its link's; a subtask's
      // own column is its place under its parent, never a row's.
      AND: [
        ...(query.sectionId === undefined
          ? []
          : [
              {
                OR: [
                  { projectId, parentTaskId: null, sectionId: query.sectionId },
                  { projectLinks: { some: { projectId, sectionId: query.sectionId } } },
                ],
              },
            ]),
        ...filters,
      ],
    };
  }

  async create(
    workspaceId: string,
    projectId: string,
    userId: string,
    payload: CreateWorkItemPayload,
    sectionId: string | null,
    position: number,
  ): Promise<ProjectWorkItem> {
    // A parent here by home or by link. A subtask lives with its parent's
    // home, so one added from a board the parent is linked into is filed
    // there, beside its siblings, rather than in a project its parent visits.
    const parent = payload.parentId
      ? await this.prisma.task.findFirst({
          where: {
            id: payload.parentId,
            workspaceId,
            OR: [{ projectId }, { projectLinks: { some: { projectId } } }],
          },
          select: { id: true, projectId: true, sectionId: true },
        })
      : null;
    const linkedParent = parent !== null && parent.projectId !== projectId;

    // A subtask's own subtasks are welcome, to any depth, as Asana's are.
    if (payload.parentId && !parent) {
      throw AppException.badRequest('BAD_REQUEST', 'That parent is not in this project.');
    }

    await this.assertAssigneesAreMembers(workspaceId, payload.assigneeIds);

    const start = initialSchedule({ date: payload.startDate, at: payload.startAt }, 'start');
    const due = initialSchedule({ date: payload.dueDate, at: payload.dueAt }, 'due');

    const homeProjectId = linkedParent ? parent.projectId : projectId;
    const status = payload.statusId
      ? await statusColumns(
          this.prisma,
          { workspaceId, projectId: homeProjectId, statusDefinitionId: null, completedAt: null },
          payload.statusId,
        )
      : {};
    // The schema accepts a priority at create — dropping it here meant a task
    // created with one arrived without it, while update honoured it.
    const priority = payload.priorityId
      ? await priorityColumns(
          this.prisma,
          { workspaceId, priorityDefinitionId: null },
          payload.priorityId,
        )
      : {};

    const created = await this.prisma.task.create({
      data: {
        workspaceId,
        projectId: homeProjectId,
        sectionId: linkedParent ? parent.sectionId : sectionId,
        parentTaskId: payload.parentId ?? null,
        title: payload.title,
        description: normalizeRichText(payload.description) ?? null,
        position,
        // A milestone or an approval is a task of that kind; an approval
        // starts out waiting for its answer.
        kind: taskKindForWorkItemType(payload.type) ?? 'TASK',
        approvalStatus: payload.type === 'APPROVAL' ? 'PENDING' : null,
        // A task carries one assignee; the contract allows a list because other
        // kinds may. The first is taken rather than silently dropping the rest.
        assigneeId: payload.assigneeIds?.[0] ?? null,
        createdById: userId,
        ...status,
        ...priority,
        startDate: start.date,
        startAt: start.at,
        dueDate: due.date,
        dueAt: due.at,
      },
      include: workItemTaskInclude,
    });

    return taskToWorkItem(created);
  }

  async update(
    workspaceId: string,
    taskId: string,
    payload: UpdateWorkItemPayload,
  ): Promise<ProjectWorkItem> {
    await this.assertAssigneesAreMembers(workspaceId, payload.assigneeIds);

    /*
     * The date and its time move as a pair, and how they move depends on what
     * is already there — so the current values are read first, but only when
     * a date field is in the payload at all. A title edit stays one query.
     */
    const touchesDates =
      payload.startDate !== undefined ||
      payload.startAt !== undefined ||
      payload.dueDate !== undefined ||
      payload.dueAt !== undefined;
    // The status and priority too. Each is held twice, and what the second
    // half becomes depends on what the task holds now.
    const existing =
      touchesDates || payload.statusId || payload.priorityId
        ? await this.prisma.task.findFirstOrThrow({
            where: { id: taskId, workspaceId },
            select: {
              startDate: true,
              startAt: true,
              dueDate: true,
              dueAt: true,
              workspaceId: true,
              projectId: true,
              statusDefinitionId: true,
              priorityDefinitionId: true,
              completedAt: true,
            },
          })
        : null;
    const start =
      existing && touchesDates
        ? resolveSchedule(
            { date: existing.startDate, at: existing.startAt },
            { date: payload.startDate, at: payload.startAt },
            'start',
          )
        : {};
    const due =
      existing && touchesDates
        ? resolveSchedule(
            { date: existing.dueDate, at: existing.dueAt },
            { date: payload.dueDate, at: payload.dueAt },
            'due',
          )
        : {};
    const status =
      existing && payload.statusId
        ? await statusColumns(this.prisma, existing, payload.statusId)
        : {};
    const priority =
      existing && payload.priorityId
        ? await priorityColumns(this.prisma, existing, payload.priorityId)
        : {};

    const updated = await this.prisma.task.update({
      where: { id: taskId },
      data: {
        ...(payload.title === undefined ? {} : { title: payload.title }),
        ...(payload.description === undefined
          ? {}
          : { description: normalizeRichText(payload.description) }),
        ...status,
        ...priority,
        ...(payload.assigneeIds === undefined
          ? {}
          : { assigneeId: payload.assigneeIds[0] ?? null }),
        ...(start.date === undefined ? {} : { startDate: start.date }),
        ...(start.at === undefined ? {} : { startAt: start.at }),
        ...(due.date === undefined ? {} : { dueDate: due.date }),
        ...(due.at === undefined ? {} : { dueAt: due.at }),
      },
      include: workItemTaskInclude,
    });

    return taskToWorkItem(updated);
  }

  /** `fromSectionId` is the section it is in now, which decides whether it is arriving. */
  async move(
    workspaceId: string,
    taskId: string,
    fromSectionId: string | null,
    sectionId: string | null,
    position: number,
  ): Promise<ProjectWorkItem> {
    const moved = await this.prisma.task.update({
      where: { id: taskId },
      data: {
        sectionId,
        position,
        ...(await this.statusOnArrival(taskId, fromSectionId, sectionId)),
      },
      include: workItemTaskInclude,
    });

    return taskToWorkItem(moved);
  }

  /**
   * Moves a task on a board it is linked into: its link there takes the
   * section and position, and its home placement is untouched. The section's
   * default status applies as it would to a task at home in it.
   */
  async moveLink(
    workspaceId: string,
    taskId: string,
    projectId: string,
    fromSectionId: string | null,
    sectionId: string | null,
    position: number,
  ): Promise<ProjectWorkItem> {
    await this.prisma.taskProject.update({
      where: { taskId_projectId: { taskId, projectId } },
      data: { sectionId, position },
    });

    const moved = await this.prisma.task.update({
      where: { id: taskId },
      data: await this.statusOnArrival(taskId, fromSectionId, sectionId),
      include: workItemTaskInclude,
    });

    return taskToWorkItem(moved);
  }

  /**
   * The section's default status, only when it has opted in.
   *
   * A section is a workflow column and a status is task state; coupling them by
   * default is how "drag a card" becomes an unexplained status change.
   * `defaultStatusId` is null unless somebody chose otherwise.
   *
   * Only on the way in: a card put in another place in the column it is already
   * in keeps the status it was given since. Otherwise tidying a column whose
   * default is open would reopen what was finished there.
   */
  private async statusOnArrival(
    taskId: string,
    fromSectionId: string | null,
    sectionId: string | null,
  ): Promise<Prisma.TaskUncheckedUpdateInput> {
    if (!sectionId || sectionId === fromSectionId) return {};

    const section = await this.prisma.section.findFirst({
      where: { id: sectionId },
      select: { defaultStatusId: true },
    });
    if (!section?.defaultStatusId) return {};

    const task = await this.prisma.task.findUniqueOrThrow({
      where: { id: taskId },
      select: { workspaceId: true, projectId: true, statusDefinitionId: true, completedAt: true },
    });

    return statusColumns(this.prisma, task, section.defaultStatusId);
  }

  /**
   * Archives a task and its subtasks together, as the task module does.
   *
   * Idempotent rather than a 409: a selection archived in bulk may already
   * hold an archived row, and refusing the whole request for it would leave the
   * person counting which of their twenty rows was the one.
   */
  async archive(workspaceId: string, taskId: string): Promise<ProjectWorkItem> {
    const archivedAt = new Date();

    const archived = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.task.findFirstOrThrow({
        where: { id: taskId, workspaceId },
        select: { archivedAt: true },
      });

      if (existing.archivedAt !== null) {
        return tx.task.findUniqueOrThrow({
          where: { id: taskId },
          include: workItemTaskInclude,
        });
      }

      // A hidden parent must not leave visible children stranded under it,
      // at any level.
      await tx.task.updateMany({
        where: { id: { in: await descendantIds(tx, [taskId]) }, archivedAt: null },
        data: { archivedAt },
      });

      return tx.task.update({
        where: { id: taskId },
        data: { archivedAt },
        include: workItemTaskInclude,
      });
    });

    return taskToWorkItem(archived);
  }

  /**
   * Assignees must be members of this workspace.
   *
   * Without it, a work item is a way to attach an arbitrary user id to a
   * project — and that id then appears in a picker, a notification and a
   * report as though the person belonged there.
   */
  private async assertAssigneesAreMembers(
    workspaceId: string,
    assigneeIds: string[] | undefined,
  ): Promise<void> {
    if (!assigneeIds?.length) return;

    const count = await this.prisma.workspaceMember.count({
      where: { workspaceId, userId: { in: assigneeIds }, deactivatedAt: null },
    });

    if (count !== new Set(assigneeIds).size) {
      throw AppException.badRequest(
        'BAD_REQUEST',
        'An assignee is not a member of this workspace.',
      );
    }
  }
}
