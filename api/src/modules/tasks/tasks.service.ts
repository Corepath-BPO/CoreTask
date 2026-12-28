import {
  ActivityAction,
  ActivityEntity,
  AutomationTrigger,
  ServerEvent,
  TaskStatus,
  WorkspaceRole,
  readRecurrence,
  recurrenceProblems,
  APPROVAL_STATUS_LABEL,
  TASK_KIND_LABEL,
  approvalCompletes,
  type StoryRef,
} from '@coretask/contracts';
import type {
  MyTaskFamilies,
  Task,
  TaskCustomFieldValue,
  TaskDetail,
  TaskListMeta,
  TaskListSummary,
} from '@coretask/types';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { ApprovalStatus, Prisma, TaskKind, type Task as PrismaTask } from '@prisma/client';

import { AppException } from '../../common/exceptions/app.exception';
import { AutomationEventPublisher } from '../automations/automation-event.publisher';
import {
  changedTaskFields,
  fieldChangeTriggers,
  taskFieldSnapshot,
} from '../automations/task-field-triggers';
import type { DefinitionLists } from '../project-views/lib/definition-filter';
import {
  compileFilters,
  compileSorts,
  type CustomFieldMap,
} from '../project-views/lib/query-compiler';
import { PaginatedResult, type ActorContext } from '../../common/types/api.types';
import { withCorrelation } from '../../common/utils/correlation.util';
import { buildPaginationMeta, toSkipTake } from '../../common/utils/pagination.util';
import { planPlacement, type OrderedItem } from '../../common/utils/position.util';
import { normalizeRichText } from '../../common/utils/rich-text.util';
import {
  initialSchedule,
  resolveSchedule,
  startOfTodayUtc,
} from '../../common/utils/schedule.util';
import { PrismaService } from '../../database/prisma.service';
import { DescriptionMentionNotifier } from '../../integrations/notifications/description-mention.notifier';
import { FollowerNotifier } from '../../integrations/notifications/follower.notifier';
import { ProjectActivityNotifier } from '../../integrations/notifications/project-activity.notifier';
import { AssignmentNotifier } from '../../integrations/notifications/assignment.notifier';
import { ProjectBroadcastService } from '../../websocket/project-broadcast.service';
import { ActivityLogsService } from '../activity-logs/activity-logs.service';
import { AsanaWriteBackCapture } from '../asana-write-back/asana-write-back.capture';
import {
  diffItemStories,
  snapshotFromTask,
  type SnapshotRefs,
} from '../activity-logs/item-stories';
import { toValueDto } from '../custom-fields/custom-field-value.mapper';
import { FormulaValuesService } from '../custom-fields/formula-values.service';
import { FollowersService } from '../followers/followers.service';
import { taskLink, taskRef } from '../followers/item-ref';
import { assertAssignable } from '../project-access/assignable';
import { ProjectAccessService } from '../project-access/project-access.service';
import {
  taskPriorityRef,
  taskStateInclude,
  taskStatusRef,
} from '../work-items/lib/work-item.mapper';

import type { CreateTaskDto, MoveTaskDto, TaskListQueryDto, UpdateTaskDto } from './dto/task.dto';
import { linkedProjectIds, taskSiblingsIn } from './task-projects';
import { ancestorsOf, descendantIds } from './task-tree';
import { spawnNextOccurrence } from './task-recurrence';
import { priorityColumns } from './task-priority';
import { statusColumns } from './task-status';
import {
  taskDetailInclude,
  taskInclude,
  taskListInclude,
  toTaskDetailDto,
  toTaskDto,
  toTaskListDto,
  type TaskWithRelations,
} from './task.mapper';

/**
 * What a view asks for. Declared here rather than imported from the controller,
 * so the read path does not depend on the shape of an HTTP request.
 */
export interface ViewQuery {
  page: number;
  limit: number;
  search?: string;
  filters?: { field: string; operator: never; value?: never }[];
  sorts?: { field: string; direction: never }[];
}

@Injectable()
export class TasksService {
  private readonly logger = new Logger(TasksService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly activity: ActivityLogsService,
    private readonly access: ProjectAccessService,
    private readonly broadcast: ProjectBroadcastService,
    private readonly automation: AutomationEventPublisher,
    private readonly assignments: AssignmentNotifier,
    private readonly mentions: DescriptionMentionNotifier,
    private readonly followers: FollowersService,
    private readonly followerNotifier: FollowerNotifier,
    private readonly formulas: FormulaValuesService,
    private readonly projectNotifier: ProjectActivityNotifier,
    @Optional() private readonly asanaWriteBack?: AsanaWriteBackCapture,
  ) {}

  async list(
    workspaceId: string,
    actor: ActorContext,
    query: TaskListQueryDto,
  ): Promise<PaginatedResult<Task, TaskListMeta>> {
    const where = this.buildWhere(workspaceId, actor, query);

    const [total, tasks] = await Promise.all([
      this.prisma.task.count({ where }),
      this.prisma.task.findMany({
        where,
        include: taskListInclude,
        // Board order first (section, then position); createdAt breaks ties so
        // paging stays stable if two positions ever collide.
        orderBy: [{ sectionId: 'asc' }, { position: 'asc' }, { createdAt: 'asc' }],
        ...toSkipTake(query),
      }),
    ]);

    const [summary, completed] = await Promise.all([
      this.summarize(where, total),
      this.completedSubtaskCounts(tasks.map((task) => task.id)),
    ]);

    return new PaginatedResult(
      tasks.map((task) => toTaskListDto(task, completed.get(task.id) ?? 0)),
      { ...buildPaginationMeta(query, total), summary },
    );
  }

  /**
   * The task list behind a project view: filtered, sorted and grouped.
   *
   * Lives here rather than in the views module so there is exactly one task
   * read path — the same include, the same DTO, the same subtask counts. A view
   * decides *which* tasks and in *what order*; it does not get its own idea of
   * what a task is.
   *
   * Filtering happens in PostgreSQL, never in the client. A project with ten
   * thousand tasks must not ship all of them so the browser can hide most.
   */
  async listForView(
    workspaceId: string,
    projectId: string,
    query: ViewQuery,
    customFields: CustomFieldMap,
    definitions: DefinitionLists,
  ): Promise<PaginatedResult<Task, TaskListMeta>> {
    const conditions = compileFilters(query.filters ?? [], customFields, definitions);

    const where: Prisma.TaskWhereInput = {
      workspaceId,
      archivedAt: null,
      parentTicketId: null,
      ...(query.search
        ? { title: { contains: query.search, mode: Prisma.QueryMode.insensitive } }
        : {}),
      // AND rather than spreading: two conditions on the same field would
      // otherwise overwrite each other and silently drop a filter. The
      // project's tasks include those linked in from elsewhere. Subtasks
      // belong under their parent, not as sibling rows, unless the project
      // lists them itself: that is a link, their own home's included.
      AND: [
        {
          OR: [{ projectId, parentTaskId: null }, { projectLinks: { some: { projectId } } }],
        },
        ...conditions,
      ],
    };

    const [total, tasks] = await Promise.all([
      this.prisma.task.count({ where }),
      this.prisma.task.findMany({
        where,
        include: taskInclude,
        orderBy: compileSorts(query.sorts ?? []),
        ...toSkipTake(query),
      }),
    ]);

    const [summary, completed, customFieldValues] = await Promise.all([
      this.summarize(where, total),
      this.completedSubtaskCounts(tasks.map((task) => task.id)),
      // One query for the whole page rather than one per row. A list of a
      // hundred tasks with four custom fields each is four hundred values, and
      // fetching them per task is the N+1 the spec warns about by name.
      this.customFieldValues(tasks.map((task) => task.id)),
    ]);

    // A task linked in from another project sits in its link's section here,
    // and so does a subtask its own home project lists.
    const links = new Map(
      (
        await this.prisma.taskProject.findMany({
          where: { projectId, taskId: { in: tasks.map((task) => task.id) } },
          select: { taskId: true, sectionId: true, position: true },
        })
      ).map((link) => [link.taskId, link]),
    );

    // Formula values last, from the stored rows just read: worked out per
    // page and never stored, so they are always right.
    const rows = await this.formulas.decorateTasks(
      projectId,
      tasks.map((task) => {
        const link =
          task.projectId === projectId && !task.parentTaskId ? undefined : links.get(task.id);
        return {
          ...toTaskDto(task, completed.get(task.id) ?? 0),
          ...(link ? { sectionId: link.sectionId, position: link.position } : {}),
          customFieldValues: customFieldValues.get(task.id) ?? [],
        };
      }),
    );

    return new PaginatedResult(rows, { ...buildPaginationMeta(query, total), summary });
  }

  /**
   * The subtasks of one parent, shaped exactly like the rows above them.
   *
   * Separate from `listForView` rather than a `parentTaskId` filter on it: that
   * endpoint compiles a saved view's filters and sorts against a closed set of
   * fields, and a drill-down is not a view. Keeping them apart means expanding
   * a row cannot be made to reach outside the project by way of a filter.
   *
   * One level, as Asana's list expands a row: a subtask's own subtasks open
   * in the task panel. Unpaged on purpose — a parent with enough children to
   * need paging is a parent that wants to be its own project.
   */
  async listSubtasksForView(
    workspaceId: string,
    projectId: string,
    parentTaskId: string,
  ): Promise<Task[]> {
    /*
     * The parent is verified against this workspace *and* project before its
     * children are read. Without it, a task id from another workspace would
     * return that workspace's subtasks: the guard proves the caller belongs to
     * the workspace in the URL, never that the id in the path does.
     */
    // In this project by home or by link: a linked task's subtasks expand
    // under it on that board too.
    const parent = await this.prisma.task.findFirst({
      where: {
        id: parentTaskId,
        workspaceId,
        OR: [{ projectId }, { projectLinks: { some: { projectId } } }],
      },
      select: { id: true },
    });
    // A ticket row expands the same way: its subtasks are tasks too.
    const ticket = parent
      ? null
      : await this.prisma.ticket.findFirst({
          where: { id: parentTaskId, workspaceId, projectId },
          select: { id: true },
        });

    if (!parent && !ticket) throw AppException.notFound('RESOURCE_NOT_FOUND', 'Task not found.');

    const subtasks = await this.prisma.task.findMany({
      where: ticket
        ? { parentTicketId: ticket.id, workspaceId, archivedAt: null }
        : { parentTaskId, workspaceId, archivedAt: null },
      include: { ...taskInclude, ...taskStateInclude },
      // The same tail the view uses, so an expanded row is ordered the way its
      // siblings are and two equal positions never swap between reads.
      orderBy: [{ position: 'asc' }, { id: 'asc' }],
    });

    const ids = subtasks.map((task) => task.id);
    const [completed, customFieldValues] = await Promise.all([
      this.completedSubtaskCounts(ids),
      this.customFieldValues(ids),
    ]);

    return this.formulas.decorateTasks(
      projectId,
      subtasks.map((task) => ({
        ...toTaskDto(task, completed.get(task.id) ?? 0),
        // As the rows above them carry it, so a status or priority of the
        // project's own reads by its name here too.
        statusRef: taskStatusRef(task),
        priorityRef: taskPriorityRef(task),
        customFieldValues: customFieldValues.get(task.id) ?? [],
      })),
    );
  }

  /** Every stored custom field value for a page of tasks, grouped by task. */
  private async customFieldValues(taskIds: string[]): Promise<Map<string, TaskCustomFieldValue[]>> {
    if (taskIds.length === 0) return new Map();

    const rows = await this.prisma.taskCustomFieldValue.findMany({
      where: { taskId: { in: taskIds } },
    });

    const grouped = new Map<string, TaskCustomFieldValue[]>();

    for (const row of rows) {
      const value = toValueDto(row);

      const bucket = grouped.get(row.taskId);
      if (bucket) bucket.push(value);
      else grouped.set(row.taskId, [value]);
    }

    return grouped;
  }

  async getDetail(workspaceId: string, taskId: string, actor: ActorContext): Promise<TaskDetail> {
    const task = await this.prisma.task.findFirst({
      where: { id: taskId, workspaceId, AND: [this.access.taskWhere(actor)] },
      include: taskDetailInclude,
    });

    if (!task) {
      throw AppException.notFound('RESOURCE_NOT_FOUND', 'Task not found.');
    }

    // The other projects, as far as the reader can see them.
    const linkIds = task.projectLinks.map((link) => link.project.id);
    const [visible, ancestors, completed] = await Promise.all([
      linkIds.length
        ? this.prisma.project
            .findMany({
              where: { AND: [{ id: { in: linkIds } }, this.access.projectWhere(actor)] },
              select: { id: true },
            })
            .then((rows) => new Set(rows.map((row) => row.id)))
        : new Set<string>(),
      // The trail back up, for "Subtask of": subtasks nest to any depth, and
      // live in their parent's project, so the reader can see every one.
      ancestorsOf(this.prisma, task),
      // A subtask with its own subtasks shows how far along they are.
      this.completedSubtaskCounts(task.subtasks.map((subtask) => subtask.id)),
    ]);

    return {
      ...toTaskDetailDto(task, (projectId) => visible.has(projectId), completed),
      ancestors,
    };
  }

  /**
   * The subtasks of one task, by the parent's id alone.
   *
   * The list view has its own route under the project (`listSubtasksForView`),
   * shaped for its cells. This one is for callers that hold nothing but a task
   * id — an n8n flow that created a task and wants to tick its children off one
   * by one — so it asks for no project and speaks the plain task shape the rest
   * of `/tasks` does. The parent is checked against the workspace first, for
   * the same reason as there: the guard proves the caller's membership, never
   * that the id in the path is theirs.
   */
  async listSubtasks(
    workspaceId: string,
    parentTaskId: string,
    actor: ActorContext,
  ): Promise<Task[]> {
    await this.requireTask(workspaceId, parentTaskId, actor);

    const subtasks = await this.prisma.task.findMany({
      where: { parentTaskId, workspaceId, archivedAt: null },
      include: taskListInclude,
      orderBy: [{ position: 'asc' }, { id: 'asc' }],
    });

    // A subtask can have its own, so each carries how many of those are done.
    const completed = await this.completedSubtaskCounts(subtasks.map((subtask) => subtask.id));
    return subtasks.map((subtask) => toTaskListDto(subtask, completed.get(subtask.id) ?? 0));
  }

  /**
   * Several parents and every open subtask of theirs, in one read: My Tasks
   * nests subtasks under their parents, and asking per parent would be a
   * request per row. Finished subtasks are only counted, on the parent: a
   * property here can have ninety of them and two still to do.
   */
  async families(
    workspaceId: string,
    parentIds: string[],
    actor: ActorContext,
  ): Promise<MyTaskFamilies> {
    const visible = { workspaceId, archivedAt: null, AND: [this.access.taskWhere(actor)] };
    const parents = await this.prisma.task.findMany({
      where: { ...visible, id: { in: parentIds } },
      include: taskListInclude,
    });
    const subtasks = await this.prisma.task.findMany({
      where: {
        ...visible,
        parentTaskId: { in: parents.map((parent) => parent.id) },
        status: { notIn: [TaskStatus.DONE, TaskStatus.CANCELLED] },
      },
      include: taskListInclude,
      orderBy: [{ position: 'asc' }, { id: 'asc' }],
    });

    const rows = [...parents, ...subtasks];
    const completed = await this.completedSubtaskCounts(rows.map((task) => task.id));
    const dto = (task: (typeof rows)[number]) => toTaskListDto(task, completed.get(task.id) ?? 0);
    return { parents: parents.map(dto), subtasks: subtasks.map(dto) };
  }

  async create(workspaceId: string, actor: ActorContext, dto: CreateTaskDto): Promise<Task> {
    const { userId } = actor;
    if (dto.parentTaskId && dto.parentTicketId) {
      throw AppException.badRequest('BAD_REQUEST', 'A subtask has one parent: a task or a ticket.');
    }

    /*
     * A ticket's subtask lives where the ticket does — its project, so a
     * private project's ticket keeps its checklist private — in no section,
     * since it is not a card on the board but a line under the ticket.
     */
    const parentTicket = dto.parentTicketId
      ? await this.requireTicketForSubtask(workspaceId, dto.parentTicketId, actor)
      : null;
    const placement = parentTicket
      ? { projectId: parentTicket.projectId, sectionId: null }
      : await this.resolvePlacement(workspaceId, actor, dto);
    await this.assertAssigneeIsMember(workspaceId, dto.assigneeId);
    await this.assertAssigneeCanSee(workspaceId, placement.projectId, dto.assigneeId);
    await assertAssignable(this.prisma, workspaceId, [placement.projectId], [dto.assigneeId]);

    // A subtask may have subtasks of its own, to any depth, as Asana's may.
    const parent = dto.parentTaskId
      ? await this.requireTask(workspaceId, dto.parentTaskId, actor, WorkspaceRole.MEMBER)
      : null;

    const siblings = await this.siblings(
      workspaceId,
      placement.sectionId,
      placement.projectId,
      dto.parentTaskId ?? null,
      parentTicket?.id ?? null,
    );

    if (dto.afterTaskId) {
      this.assertSibling(siblings, dto.afterTaskId);
    }

    const plan = planPlacement(siblings, dto.afterTaskId);
    const status = dto.status ?? TaskStatus.TODO;
    const start = initialSchedule({ date: dto.startDate, at: dto.startAt }, 'start');
    const due = initialSchedule({ date: dto.dueDate, at: dto.dueAt }, 'due');

    const created = await this.prisma.$transaction(async (tx) => {
      await this.applyRebalance(tx, plan.rebalance);

      return tx.task.create({
        data: {
          workspaceId,
          projectId: placement.projectId,
          sectionId: placement.sectionId,
          parentTaskId: dto.parentTaskId ?? null,
          parentTicketId: parentTicket?.id ?? null,
          title: dto.title,
          description: normalizeRichText(dto.description) ?? null,
          status,
          ...(dto.priority ? { priority: dto.priority } : {}),
          position: plan.position,
          assigneeId: dto.assigneeId ?? null,
          createdById: userId,
          startDate: start.date,
          startAt: start.at,
          dueDate: due.date,
          dueAt: due.at,
          completedAt: status === TaskStatus.DONE ? new Date() : null,
          estimatedMinutes: dto.estimatedMinutes ?? null,
          kind: dto.kind ?? TaskKind.TASK,
          // An approval starts out waiting for its answer.
          approvalStatus: dto.kind === TaskKind.APPROVAL ? ApprovalStatus.PENDING : null,
        },
        include: taskInclude,
      });
    });

    await this.activity.record({
      workspaceId,
      actorId: userId,
      action: ActivityAction.CREATED,
      entity: ActivityEntity.TASK,
      entityId: created.id,
      projectId: created.projectId,
      summary: `Created task "${created.title}"`,
      metadata: { projectId: created.projectId, sectionId: created.sectionId },
    });

    if (parentTicket) {
      await this.activity.record({
        workspaceId,
        actorId: userId,
        action: ActivityAction.UPDATED,
        entity: ActivityEntity.TICKET,
        entityId: parentTicket.id,
        projectId: parentTicket.projectId,
        summary: `Added subtask "${created.title}"`,
        metadata: { subtaskId: created.id },
      });
    }

    // The parent's feed says a subtask arrived; the subtask's own line above
    // says it was created. Two readers, two lines.
    if (parent) {
      await this.activity.record({
        workspaceId,
        actorId: userId,
        action: ActivityAction.SUBTASK_ADDED,
        entity: ActivityEntity.TASK,
        entityId: parent.id,
        projectId: parent.projectId,
        summary: `Added subtask “${created.title}”`,
        metadata: { subtaskId: created.id, title: created.title },
      });
    }

    const task = toTaskDto(created);
    void this.broadcast.emit(
      workspaceId,
      created.projectId,
      ServerEvent.TASK_CREATED,
      withCorrelation(task, dto.correlationId),
    );

    // The creator and the assignee follow from the start, as in Asana.
    await this.followers.ensure(workspaceId, taskLink(created.id), [userId, created.assigneeId]);

    if (created.projectId) {
      await this.automation.publish({
        workspaceId,
        projectId: created.projectId,
        trigger: AutomationTrigger.TASK_CREATED,
        entityType: 'TASK',
        entityId: created.id,
        actorId: userId,
        after: { title: created.title, sectionId: created.sectionId },
      });
    }

    // Members who asked to hear of new tasks; a subtask is its parent's business.
    if (created.projectId && !parent) {
      await this.projectNotifier.itemAdded(
        taskRef(workspaceId, created),
        created.projectId,
        userId,
        created.assigneeId ? [created.assigneeId] : [],
      );
    }

    await this.notifyAssignment(workspaceId, userId, created, null);
    await this.mentions.notify({
      workspaceId,
      actorId: userId,
      entity: 'TASK',
      entityId: created.id,
      projectId: created.projectId,
      label: `“${created.title}”`,
      actionUrl: `/my-tasks?task=${created.id}`,
      before: null,
      after: created.description,
    });

    return task;
  }

  async update(
    workspaceId: string,
    actor: ActorContext,
    taskId: string,
    dto: UpdateTaskDto,
  ): Promise<Task> {
    const { userId } = actor;
    const existing = await this.requireTask(workspaceId, taskId, actor, WorkspaceRole.MEMBER);
    await this.assertAssigneeIsMember(workspaceId, dto.assigneeId);
    await this.assertAssigneeCanSee(workspaceId, existing.projectId, dto.assigneeId);
    // A new assignee only: one given before the limit, or brought across from
    // Asana, stays through any other edit.
    if (dto.assigneeId && dto.assigneeId !== existing.assigneeId) {
      await assertAssignable(
        this.prisma,
        workspaceId,
        [existing.projectId, ...(await linkedProjectIds(this.prisma, taskId))],
        [dto.assigneeId],
      );
    }
    await this.assertTeamInWorkspace(workspaceId, dto.teamId);

    const data: Prisma.TaskUpdateInput = {};
    if (dto.title !== undefined) data.title = dto.title;
    if (dto.description !== undefined) data.description = normalizeRichText(dto.description);
    if (dto.estimatedMinutes !== undefined) data.estimatedMinutes = dto.estimatedMinutes;
    if (dto.recurrence !== undefined) {
      if (dto.recurrence === null) {
        data.recurrence = Prisma.DbNull;
      } else {
        const problems = recurrenceProblems(dto.recurrence);
        if (problems.length > 0) {
          throw AppException.badRequest('BAD_REQUEST', problems.join(' '));
        }
        data.recurrence = readRecurrence(dto.recurrence) as unknown as Prisma.InputJsonValue;
      }
    }

    // The date and its time move as a pair — see `resolveSchedule`.
    const start = resolveSchedule(
      { date: existing.startDate, at: existing.startAt },
      { date: dto.startDate, at: dto.startAt },
      'start',
    );
    if (start.date !== undefined) data.startDate = start.date;
    if (start.at !== undefined) data.startAt = start.at;

    const due = resolveSchedule(
      { date: existing.dueDate, at: existing.dueAt },
      { date: dto.dueDate, at: dto.dueAt },
      'due',
    );
    if (due.date !== undefined) data.dueDate = due.date;
    if (due.at !== undefined) data.dueAt = due.at;
    if (dto.assigneeId !== undefined) {
      data.assignee = dto.assigneeId ? { connect: { id: dto.assigneeId } } : { disconnect: true };
    }
    if (dto.teamId !== undefined) {
      data.team = dto.teamId ? { connect: { id: dto.teamId } } : { disconnect: true };
    }

    // Converting: an approval starts out waiting for an answer, and anything
    // that stops being an approval stops having one.
    const kind = dto.kind ?? existing.kind;
    if (dto.kind !== undefined && dto.kind !== existing.kind) {
      data.kind = dto.kind;
      data.approvalStatus = dto.kind === TaskKind.APPROVAL ? ApprovalStatus.PENDING : null;
    }

    /*
     * Deciding an approval. The decision is the completion: approving or
     * rejecting closes it, requesting changes reopens it — and it wins over
     * a status sent alongside, because the decision is what somebody chose.
     */
    let status = dto.status;
    if (dto.approvalStatus !== undefined) {
      if (kind !== TaskKind.APPROVAL) {
        throw AppException.badRequest('BAD_REQUEST', 'Only an approval takes a decision.');
      }
      data.approvalStatus = dto.approvalStatus;
      status = approvalCompletes(dto.approvalStatus) ? TaskStatus.DONE : TaskStatus.TODO;
    }

    // `completedAt` is derived from status rather than settable, so the two
    // can never disagree about whether the task is done.
    if (status !== undefined) {
      const { statusDefinitionId, ...columns } = await statusColumns(this.prisma, existing, status);
      Object.assign(data, columns);
      if (statusDefinitionId !== undefined) {
        data.statusDefinition = statusDefinitionId
          ? { connect: { id: statusDefinitionId } }
          : { disconnect: true };
      }
    }
    if (dto.priority !== undefined) {
      const { priorityDefinitionId, ...columns } = await priorityColumns(
        this.prisma,
        existing,
        dto.priority,
      );
      Object.assign(data, columns);
      if (priorityDefinitionId !== undefined) {
        data.priorityDefinition = priorityDefinitionId
          ? { connect: { id: priorityDefinitionId } }
          : { disconnect: true };
      }
    }

    if (Object.keys(data).length === 0) {
      throw AppException.badRequest('BAD_REQUEST', 'Provide at least one field to update.');
    }

    const updated = await this.prisma.task.update({
      where: { id: taskId },
      data,
      include: taskInclude,
    });

    /*
     * One story per property that moved, so the panel reads "changed the due
     * date from Sep 1 to Sep 12" rather than "updated task". An edit the diff
     * cannot describe — the estimate, say — still leaves the plain line.
     */
    const stories = diffItemStories(
      snapshotFromTask(existing, {
        ...(await this.refsFor(existing.assigneeId, updated.assignee)),
        team: await this.teamRef(existing.teamId, updated.team),
      }),
      snapshotFromTask(updated, {
        assignee: this.assigneeRef(updated.assignee),
        team: updated.team ? { id: updated.team.id, label: updated.team.name } : null,
      }),
      'task',
    );
    const context = {
      workspaceId,
      actorId: userId,
      entity: ActivityEntity.TASK,
      entityId: taskId,
      projectId: updated.projectId,
    };
    if (stories.length > 0) {
      await this.activity.recordStories(context, stories);
    } else {
      await this.activity.record({
        ...context,
        action: ActivityAction.UPDATED,
        summary: `Updated task "${updated.title}"`,
        metadata: { fields: Object.keys(data) },
      });
    }

    // The two changes the story diff does not describe, in words.
    if (existing.kind !== updated.kind) {
      await this.activity.record({
        ...context,
        action: ActivityAction.UPDATED,
        summary: `Converted "${updated.title}" to ${TASK_KIND_LABEL[updated.kind].toLowerCase()}`,
        metadata: { from: existing.kind, to: updated.kind },
      });
    }
    if (dto.approvalStatus !== undefined && existing.approvalStatus !== updated.approvalStatus) {
      await this.activity.record({
        ...context,
        action: ActivityAction.STATUS_CHANGED,
        summary: `${APPROVAL_STATUS_LABEL[dto.approvalStatus]}: "${updated.title}"`,
        metadata: { approvalStatus: dto.approvalStatus },
      });
    }

    // A repeating task, just finished, makes its next occurrence.
    if (existing.completedAt === null && updated.completedAt !== null) {
      await spawnNextOccurrence(this.prisma, updated.id, userId);
    }

    const task = await this.withSubtaskRollup(updated);
    void this.broadcastEverywhere(
      workspaceId,
      updated.id,
      updated.projectId,
      ServerEvent.TASK_UPDATED,
      withCorrelation(task, dto.correlationId),
    );

    if (updated.assigneeId && updated.assigneeId !== existing.assigneeId) {
      await this.followers.ensure(workspaceId, taskLink(updated.id), [updated.assigneeId]);
    }
    const told = await this.followerNotifier.notifyStories(
      taskRef(workspaceId, updated),
      userId,
      stories,
    );
    if (updated.projectId && existing.completedAt === null && updated.completedAt !== null) {
      await this.projectNotifier.itemCompleted(
        taskRef(workspaceId, updated),
        updated.projectId,
        userId,
        told,
      );
    }

    /*
     * Announced after the write has landed, never before: a rule must react to
     * what is true, not to what is about to be attempted. Fire-and-forget,
     * because an automation failing to enqueue must not fail the edit.
     */
    if (updated.projectId) {
      const triggers: AutomationTrigger[] = [AutomationTrigger.TASK_UPDATED];
      if (existing.status !== updated.status) triggers.push(AutomationTrigger.TASK_STATUS_CHANGED);
      if (existing.priority !== updated.priority) {
        triggers.push(AutomationTrigger.TASK_PRIORITY_CHANGED);
      }
      if (existing.assigneeId !== updated.assigneeId && updated.assigneeId) {
        triggers.push(AutomationTrigger.TASK_ASSIGNED);
      }
      if (existing.completedAt === null && updated.completedAt !== null) {
        triggers.push(AutomationTrigger.TASK_COMPLETED);
      }
      if (existing.kind !== updated.kind) triggers.push(AutomationTrigger.TASK_TYPE_CHANGED);
      if (existing.approvalStatus !== updated.approvalStatus && updated.approvalStatus) {
        triggers.push(AutomationTrigger.APPROVAL_STATUS_CHANGED);
      }
      // The fields a rule can watch on their own — the same derivation the
      // list view's edits and a rule's own writes use.
      const watched = changedTaskFields(existing, updated);
      triggers.push(...fieldChangeTriggers(watched));
      // Every field the write changed, by the list view's names, for what
      // needs the fields rather than the triggers: Asana write-back.
      const changedFields = [
        ...watched,
        ...(existing.status !== updated.status ||
        (existing.completedAt === null) !== (updated.completedAt === null)
          ? ['status']
          : []),
        ...(existing.priority !== updated.priority ? ['priority'] : []),
        ...(existing.assigneeId !== updated.assigneeId ? ['assignees'] : []),
      ];

      for (const trigger of [...new Set(triggers)]) {
        await this.automation.publish({
          workspaceId,
          projectId: updated.projectId,
          trigger,
          entityType: 'TASK',
          entityId: updated.id,
          actorId: userId,
          ...(trigger === AutomationTrigger.TASK_UPDATED ? { changedFields } : {}),
          before: {
            status: existing.status,
            priority: existing.priority,
            assigneeId: existing.assigneeId,
            ...taskFieldSnapshot(existing),
          },
          after: {
            status: updated.status,
            priority: updated.priority,
            assigneeId: updated.assigneeId,
            ...taskFieldSnapshot(updated),
          },
        });
      }
    }
    await this.notifyAssignment(workspaceId, userId, updated, existing.assigneeId);
    if (dto.description !== undefined) {
      await this.mentions.notify({
        workspaceId,
        actorId: userId,
        entity: 'TASK',
        entityId: updated.id,
        projectId: updated.projectId,
        label: `“${updated.title}”`,
        actionUrl: `/my-tasks?task=${updated.id}`,
        before: existing.description,
        after: updated.description,
      });
    }

    return task;
  }

  /** Moves a task within or between columns. */
  async move(
    workspaceId: string,
    actor: ActorContext,
    taskId: string,
    dto: MoveTaskDto,
  ): Promise<Task> {
    const { userId } = actor;
    const existing = await this.requireTask(workspaceId, taskId, actor, WorkspaceRole.MEMBER);

    const section = dto.sectionId ? await this.requireSection(workspaceId, dto.sectionId) : null;

    // A column of another project: allowed only where the task is linked in,
    // and then it moves the link — the task's place on that board — while
    // its home stays where it is. A subtask its own home project lists is a
    // row there by a link too, and its place under its parent stays put.
    const otherProject = Boolean(
      section && existing.projectId && section.projectId !== existing.projectId,
    );
    if (section && existing.projectId && (otherProject || existing.parentTaskId)) {
      const link = await this.prisma.taskProject.findUnique({
        where: { taskId_projectId: { taskId, projectId: section.projectId } },
      });
      if (link) {
        return this.moveLink(
          workspaceId,
          actor,
          existing,
          section,
          link.sectionId,
          dto.afterTaskId,
        );
      }
      if (otherProject) {
        throw AppException.badRequest(
          'BAD_REQUEST',
          'That section belongs to a different project.',
        );
      }
    }

    // A workspace-level task joining a project's column is a write into that
    // project, which the caller must be allowed to make.
    if (section && !existing.projectId) {
      await this.access.requireAccess(workspaceId, section.projectId, actor, WorkspaceRole.MEMBER);
    }

    const projectId = section?.projectId ?? existing.projectId;
    const siblings = await this.siblings(
      workspaceId,
      dto.sectionId,
      projectId,
      existing.parentTaskId,
    );

    if (dto.afterTaskId) {
      this.assertSibling(siblings, dto.afterTaskId);
    }

    const plan = planPlacement(siblings, dto.afterTaskId, taskId);

    const updated = await this.prisma.$transaction(async (tx) => {
      await this.applyRebalance(tx, plan.rebalance);

      return tx.task.update({
        where: { id: taskId },
        data: { sectionId: dto.sectionId, projectId, position: plan.position },
        include: taskInclude,
      });
    });

    if (existing.sectionId !== dto.sectionId) {
      const from = existing.sectionId
        ? await this.prisma.section.findUnique({
            where: { id: existing.sectionId },
            select: { id: true, name: true },
          })
        : null;

      await this.activity.recordStories(
        {
          workspaceId,
          actorId: userId,
          entity: ActivityEntity.TASK,
          entityId: taskId,
          projectId: updated.projectId,
        },
        diffItemStories(
          snapshotFromTask(existing, { section: from ? { id: from.id, label: from.name } : null }),
          snapshotFromTask(updated, {
            section: section ? { id: section.id, label: section.name } : null,
          }),
          'task',
        ),
      );
    }

    const task = await this.withSubtaskRollup(updated);

    if (updated.projectId) {
      await this.automation.publish({
        workspaceId,
        projectId: updated.projectId,
        trigger: AutomationTrigger.TASK_MOVED_TO_SECTION,
        entityType: 'TASK',
        entityId: updated.id,
        actorId: userId,
        before: { sectionId: existing.sectionId },
        after: { sectionId: updated.sectionId },
      });
    }

    void this.broadcast.emit(workspaceId, updated.projectId, ServerEvent.TASK_MOVED, {
      task,
      fromSectionId: existing.sectionId,
    });

    return task;
  }

  /**
   * A move on a board the task is linked into: the link takes the section and
   * the position among that section's cards, home and linked alike. The
   * story, the rule trigger and the broadcast are that project's.
   */
  private async moveLink(
    workspaceId: string,
    actor: ActorContext,
    existing: PrismaTask,
    section: { id: string; name: string; projectId: string },
    fromSectionId: string | null,
    afterTaskId: string | null | undefined,
  ): Promise<Task> {
    const siblings = await taskSiblingsIn(this.prisma, workspaceId, section.projectId, section.id);
    if (afterTaskId) this.assertSibling(siblings, afterTaskId);
    const plan = planPlacement(siblings, afterTaskId, existing.id);
    const linkedIds = new Set(siblings.filter((row) => row.linked).map((row) => row.id));

    await this.prisma.$transaction(async (tx) => {
      // A renumbering touches both kinds of card: home rows and links.
      for (const entry of plan.rebalance) {
        if (linkedIds.has(entry.id)) {
          await tx.taskProject.update({
            where: { taskId_projectId: { taskId: entry.id, projectId: section.projectId } },
            data: { position: entry.position },
          });
        } else {
          await tx.task.update({ where: { id: entry.id }, data: { position: entry.position } });
        }
      }
      await tx.taskProject.update({
        where: { taskId_projectId: { taskId: existing.id, projectId: section.projectId } },
        data: { sectionId: section.id, position: plan.position },
      });
    });

    if (fromSectionId !== section.id) {
      const from = fromSectionId
        ? await this.prisma.section.findUnique({
            where: { id: fromSectionId },
            select: { id: true, name: true },
          })
        : null;
      await this.activity.recordStories(
        {
          workspaceId,
          actorId: actor.userId,
          entity: ActivityEntity.TASK,
          entityId: existing.id,
          projectId: section.projectId,
        },
        diffItemStories(
          snapshotFromTask(existing, { section: from ? { id: from.id, label: from.name } : null }),
          snapshotFromTask(existing, { section: { id: section.id, label: section.name } }),
          'task',
        ),
      );

      await this.automation.publish({
        workspaceId,
        projectId: section.projectId,
        trigger: AutomationTrigger.TASK_MOVED_TO_SECTION,
        entityType: 'TASK',
        entityId: existing.id,
        actorId: actor.userId,
        before: { sectionId: fromSectionId },
        after: { sectionId: section.id },
      });
    }

    const row = await this.prisma.task.findUniqueOrThrow({
      where: { id: existing.id },
      include: taskInclude,
    });
    const task = await this.withSubtaskRollup(row);
    // On that board the task sits in its link's column.
    const here = { ...task, sectionId: section.id, position: plan.position };

    void this.broadcast.emit(workspaceId, section.projectId, ServerEvent.TASK_MOVED, {
      task: here,
      fromSectionId,
    });

    return here;
  }

  /**
   * "Mark as duplicate", as Asana has it: the task is completed and points at
   * the one it repeats, and its collaborators join that one so nobody stops
   * hearing about the work. The original must be a task the caller can see,
   * and not itself a duplicate of this one.
   */
  async markDuplicate(
    workspaceId: string,
    actor: ActorContext,
    taskId: string,
    originalId: string,
  ): Promise<TaskDetail> {
    if (taskId === originalId) {
      throw AppException.badRequest('BAD_REQUEST', 'A task cannot be a duplicate of itself.');
    }
    const task = await this.requireTask(workspaceId, taskId, actor, WorkspaceRole.MEMBER);
    const original = await this.requireTask(workspaceId, originalId, actor);
    if (original.duplicateOfId === taskId) {
      throw AppException.badRequest('BAD_REQUEST', 'That task is already a duplicate of this one.');
    }

    if (task.completedAt === null) {
      await this.update(workspaceId, actor, taskId, { status: TaskStatus.DONE } as UpdateTaskDto);
    }
    await this.prisma.task.update({ where: { id: taskId }, data: { duplicateOfId: originalId } });

    const followers = await this.prisma.follower.findMany({
      where: { taskId },
      select: { userId: true },
    });
    await this.followers.ensure(workspaceId, taskLink(originalId), [
      ...followers.map((follower) => follower.userId),
      task.assigneeId,
    ]);

    await this.activity.record({
      workspaceId,
      actorId: actor.userId,
      action: ActivityAction.UPDATED,
      entity: ActivityEntity.TASK,
      entityId: taskId,
      projectId: task.projectId,
      summary: `Marked "${task.title}" as a duplicate of "${original.title}"`,
      metadata: { duplicateOfId: originalId },
    });
    await this.announceUpdated(workspaceId, taskId);
    return this.getDetail(workspaceId, taskId, actor);
  }

  /** Undoes "Mark as duplicate"; the task stays complete until someone reopens it. */
  async clearDuplicate(
    workspaceId: string,
    actor: ActorContext,
    taskId: string,
  ): Promise<TaskDetail> {
    const task = await this.requireTask(workspaceId, taskId, actor, WorkspaceRole.MEMBER);
    if (task.duplicateOfId !== null) {
      await this.prisma.task.update({ where: { id: taskId }, data: { duplicateOfId: null } });
      await this.activity.record({
        workspaceId,
        actorId: actor.userId,
        action: ActivityAction.UPDATED,
        entity: ActivityEntity.TASK,
        entityId: taskId,
        projectId: task.projectId,
        summary: `"${task.title}" is no longer marked as a duplicate`,
      });
      await this.announceUpdated(workspaceId, taskId);
    }
    return this.getDetail(workspaceId, taskId, actor);
  }

  /**
   * Tells every list, board and panel showing the task that something about
   * it changed off the task row itself — its tags, say.
   */
  async announceUpdated(workspaceId: string, taskId: string): Promise<void> {
    const row = await this.prisma.task.findUnique({ where: { id: taskId }, include: taskInclude });
    if (!row) return;
    const task = await this.withSubtaskRollup(row);
    await this.broadcastEverywhere(
      workspaceId,
      taskId,
      row.projectId,
      ServerEvent.TASK_UPDATED,
      task,
    );
    const occurredAt = new Date().toISOString();
    const projectIds = [row.projectId, ...(await linkedProjectIds(this.prisma, taskId))];
    for (const projectId of projectIds) {
      if (!projectId) continue;
      void this.broadcast.emit(workspaceId, projectId, ServerEvent.WORK_ITEM_UPDATED, {
        workspaceId,
        projectId,
        occurredAt,
      });
    }
  }

  /**
   * A task event for every project the task is in, so a board it is linked
   * into — perhaps the only one a viewer can open — hears of the change too.
   */
  private async broadcastEverywhere(
    workspaceId: string,
    taskId: string,
    homeProjectId: string | null,
    event: string,
    payload: unknown,
  ): Promise<void> {
    void this.broadcast.emit(workspaceId, homeProjectId, event, payload);
    for (const projectId of await linkedProjectIds(this.prisma, taskId)) {
      void this.broadcast.emit(workspaceId, projectId, event, payload);
    }
  }

  /**
   * Archives rather than deletes: activity, comments and subtasks keep
   * referring to the task, and archiving is reversible.
   */
  async archive(workspaceId: string, actor: ActorContext, taskId: string): Promise<Task> {
    const { userId } = actor;
    const existing = await this.requireTask(workspaceId, taskId, actor, WorkspaceRole.MEMBER);

    if (existing.archivedAt !== null) {
      throw AppException.conflict('RESOURCE_CONFLICT', 'This task is already archived.');
    }

    const archivedAt = new Date();

    const updated = await this.prisma.$transaction(async (tx) => {
      // Archiving a parent takes its subtasks with it, at every level; leaving
      // them visible under a hidden parent would strand them.
      await tx.task.updateMany({
        where: { id: { in: await descendantIds(tx, [taskId]) }, archivedAt: null },
        data: { archivedAt },
      });

      return tx.task.update({
        where: { id: taskId },
        data: { archivedAt },
        include: taskInclude,
      });
    });

    await this.activity.record({
      workspaceId,
      actorId: userId,
      action: ActivityAction.ARCHIVED,
      entity: ActivityEntity.TASK,
      entityId: taskId,
      projectId: existing.projectId,
      summary: `Archived task "${existing.title}"`,
    });
    await this.asanaWriteBack?.taskArchived(workspaceId, taskId, userId);

    const task = await this.withSubtaskRollup(updated);
    void this.broadcastEverywhere(
      workspaceId,
      updated.id,
      updated.projectId,
      ServerEvent.TASK_ARCHIVED,
      task,
    );

    return task;
  }

  async restore(workspaceId: string, actor: ActorContext, taskId: string): Promise<Task> {
    const { userId } = actor;
    const existing = await this.requireTask(workspaceId, taskId, actor, WorkspaceRole.MEMBER);

    if (existing.archivedAt === null) {
      throw AppException.conflict('RESOURCE_CONFLICT', 'This task is not archived.');
    }

    const updated = await this.prisma.task.update({
      where: { id: taskId },
      data: { archivedAt: null },
      include: taskInclude,
    });

    await this.activity.record({
      workspaceId,
      actorId: userId,
      action: ActivityAction.RESTORED,
      entity: ActivityEntity.TASK,
      entityId: taskId,
      projectId: existing.projectId,
      summary: `Restored task "${existing.title}"`,
    });

    const task = await this.withSubtaskRollup(updated);
    void this.broadcastEverywhere(
      workspaceId,
      updated.id,
      updated.projectId,
      ServerEvent.TASK_UPDATED,
      task,
    );

    return task;
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private buildWhere(
    workspaceId: string,
    actor: ActorContext,
    query: TaskListQueryDto,
  ): Prisma.TaskWhereInput {
    // `me` saves the client a round trip to learn its own id, and means a
    // shared "my tasks" link resolves per viewer.
    const assigneeId = query.assigneeId === 'me' ? actor.userId : query.assigneeId;

    return {
      workspaceId,
      // Under AND: `summarize` spreads this where and sets its own OR on top.
      AND: [
        this.access.taskWhere(actor),
        // A project's tasks include those linked in from elsewhere.
        ...(query.projectId
          ? [
              {
                OR: [
                  { projectId: query.projectId },
                  { projectLinks: { some: { projectId: query.projectId } } },
                ],
              },
            ]
          : []),
      ],
      ...(query.includeArchived ? {} : { archivedAt: null }),
      ...(query.includeSubtasks ? {} : { parentTaskId: null, parentTicketId: null }),
      ...(query.sectionId ? { sectionId: query.sectionId } : {}),
      ...(query.kind ? { kind: query.kind } : {}),
      ...(assigneeId ? { assigneeId } : {}),
      ...(query.status?.length ? { status: { in: query.status } } : {}),
      ...(query.priority?.length ? { priority: { in: query.priority } } : {}),
      ...(query.search ? { title: { contains: query.search, mode: 'insensitive' } } : {}),
      ...(query.dueBefore || query.dueAfter
        ? {
            dueDate: {
              ...(query.dueAfter ? { gte: new Date(query.dueAfter) } : {}),
              ...(query.dueBefore ? { lte: new Date(query.dueBefore) } : {}),
            },
          }
        : {}),
    };
  }

  /** Rollup over the whole filter, not just the current page. */
  private async summarize(where: Prisma.TaskWhereInput, total: number): Promise<TaskListSummary> {
    const now = new Date();
    const [completed, overdue, unassigned] = await Promise.all([
      this.prisma.task.count({ where: { ...where, status: TaskStatus.DONE } }),
      this.prisma.task.count({
        where: {
          ...where,
          /*
           * A task with a time is late the moment that instant passes; one
           * without is late only once its calendar day is over. Comparing the
           * date column against "now" made a task due today overdue from a
           * minute past midnight UTC.
           */
          OR: [{ dueAt: { lt: now } }, { dueAt: null, dueDate: { lt: startOfTodayUtc(now) } }],
          status: { notIn: [TaskStatus.DONE, TaskStatus.CANCELLED] },
        },
      }),
      // Under AND, not spread: spreading replaced an assignee filter, so a
      // reader's own list counted every unassigned task in the workspace.
      this.prisma.task.count({ where: { AND: [where, { assigneeId: null }] } }),
    ]);

    return { total, completed, overdue, unassigned };
  }

  /**
   * Resolves the project/section a new task belongs to.
   *
   * A section implies its project, so the client only has to supply one; when
   * both are given they must agree.
   */
  private async resolvePlacement(
    workspaceId: string,
    actor: ActorContext,
    dto: CreateTaskDto,
  ): Promise<{ projectId: string | null; sectionId: string | null }> {
    // The project arrives in the body, where `ProjectAccessGuard` cannot see
    // it, so the check happens here: invisible is a 404, visible but read-only
    // is a 403.
    if (!dto.sectionId) {
      if (dto.projectId) {
        await this.access.requireAccess(workspaceId, dto.projectId, actor, WorkspaceRole.MEMBER);
      }
      return { projectId: dto.projectId ?? null, sectionId: null };
    }

    const section = await this.requireSection(workspaceId, dto.sectionId);

    if (dto.projectId && dto.projectId !== section.projectId) {
      throw AppException.badRequest(
        'BAD_REQUEST',
        'The section does not belong to the given project.',
      );
    }

    await this.access.requireAccess(workspaceId, section.projectId, actor, WorkspaceRole.MEMBER);

    return { projectId: section.projectId, sectionId: section.id };
  }

  /**
   * Tasks that share an ordering scope.
   *
   * Sectionless tasks are ordered per project (or across the workspace when
   * they have neither), and subtasks are ordered within their parent.
   */
  private siblings(
    workspaceId: string,
    sectionId: string | null | undefined,
    projectId: string | null,
    parentTaskId: string | null,
    parentTicketId: string | null = null,
  ): Promise<OrderedItem[]> {
    return this.prisma.task.findMany({
      where: {
        workspaceId,
        archivedAt: null,
        // A ticket's subtasks are one list, whatever project or section.
        ...(parentTicketId
          ? { parentTicketId }
          : {
              parentTaskId,
              parentTicketId: null,
              ...(sectionId ? { sectionId } : { sectionId: null, projectId }),
            }),
      },
      orderBy: { position: 'asc' },
      select: { id: true, position: true },
    });
  }

  private assertSibling(siblings: readonly OrderedItem[], afterTaskId: string): void {
    if (!siblings.some((sibling) => sibling.id === afterTaskId)) {
      throw AppException.badRequest(
        'BAD_REQUEST',
        'The task to position after is not in the same list.',
      );
    }
  }

  private async applyRebalance(
    tx: Prisma.TransactionClient,
    entries: readonly OrderedItem[],
  ): Promise<void> {
    for (const entry of entries) {
      await tx.task.update({ where: { id: entry.id }, data: { position: entry.position } });
    }
  }

  /**
   * Public so other modules can resolve a task without reimplementing the
   * workspace scoping — `CommentsService` uses it to attach a thread to a task
   * it has proven the caller can see.
   *
   * "Can see" now includes the project's privacy: a task in a private project
   * the caller is not in does not exist for them. With `minimumRole`, it also
   * checks the caller acts with at least that role in the task's project.
   */
  async requireTask(
    workspaceId: string,
    taskId: string,
    actor: ActorContext,
    minimumRole?: WorkspaceRole,
  ): Promise<PrismaTask> {
    const task = await this.prisma.task.findFirst({
      where: { id: taskId, workspaceId, AND: [this.access.taskWhere(actor)] },
    });

    if (!task) {
      throw AppException.notFound('RESOURCE_NOT_FOUND', 'Task not found.');
    }

    // The best role across the task's projects: an editor of any project it
    // is in may edit it.
    if (minimumRole) {
      await this.access.assertEffectiveTaskRole(task, actor, minimumRole);
    }

    return task;
  }

  /**
   * The ticket a new subtask goes under: in this workspace, visible to the
   * caller, open, and in a project the caller may add work to.
   */
  private async requireTicketForSubtask(
    workspaceId: string,
    ticketId: string,
    actor: ActorContext,
  ): Promise<{ id: string; projectId: string | null }> {
    const ticket = await this.prisma.ticket.findFirst({
      where: { id: ticketId, workspaceId, archivedAt: null, AND: [this.access.scopedWhere(actor)] },
      select: { id: true, projectId: true },
    });
    if (!ticket) throw AppException.notFound('RESOURCE_NOT_FOUND', 'Ticket not found.');

    await this.access.assertEffectiveRole(ticket.projectId, actor, WorkspaceRole.MEMBER);
    return ticket;
  }

  private async requireSection(workspaceId: string, sectionId: string) {
    const section = await this.prisma.section.findFirst({
      where: { id: sectionId, workspaceId },
      select: { id: true, name: true, projectId: true },
    });

    if (!section) {
      throw AppException.notFound('RESOURCE_NOT_FOUND', 'Section not found.');
    }

    return section;
  }

  private assigneeRef(
    assignee: { id: string; name: string } | null,
  ): { id: string; label: string } | null {
    return assignee ? { id: assignee.id, label: assignee.name } : null;
  }

  /**
   * The previous assignee as a story ref. The row before the write carries
   * only the id, so the name is looked up — unless it is the same person the
   * write left in place, whose name is already in hand.
   */
  private async refsFor(
    previousAssigneeId: string | null,
    current: { id: string; name: string } | null,
  ): Promise<SnapshotRefs> {
    if (!previousAssigneeId) return { assignee: null };
    if (current && current.id === previousAssigneeId) {
      return { assignee: this.assigneeRef(current) };
    }

    const user = await this.prisma.user.findUnique({
      where: { id: previousAssigneeId },
      select: { id: true, name: true },
    });

    return {
      assignee: user ? this.assigneeRef(user) : { id: previousAssigneeId, label: 'Someone' },
    };
  }

  /** A team as a story names it — the one just loaded when it is the same team. */
  private async teamRef(
    teamId: string | null,
    current: { id: string; name: string } | null,
  ): Promise<StoryRef | null> {
    if (!teamId) return null;
    if (current?.id === teamId) return { id: current.id, label: current.name };

    const team = await this.prisma.team.findUnique({
      where: { id: teamId },
      select: { id: true, name: true },
    });
    return { id: teamId, label: team?.name ?? 'a team that was removed' };
  }

  /**
   * A team of this workspace, or nothing. An id from another workspace is
   * refused as missing, not as forbidden — the same as every other lookup.
   */
  private async assertTeamInWorkspace(
    workspaceId: string,
    teamId: string | null | undefined,
  ): Promise<void> {
    if (!teamId) return;

    const team = await this.prisma.team.findFirst({
      where: { id: teamId, workspaceId },
      select: { id: true },
    });
    if (!team) {
      throw AppException.badRequest('BAD_REQUEST', 'That team is not in this workspace.');
    }
  }

  private async assertAssigneeIsMember(
    workspaceId: string,
    assigneeId: string | null | undefined,
  ): Promise<void> {
    if (!assigneeId) return;

    const membership = await this.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: assigneeId }, deactivatedAt: null },
      select: { id: true },
    });

    if (!membership) {
      throw AppException.badRequest('BAD_REQUEST', 'The assignee must be a workspace member.');
    }
  }

  /** Assigning work someone cannot open helps nobody: they would get a notification to a 404. */
  private async assertAssigneeCanSee(
    workspaceId: string,
    projectId: string | null,
    assigneeId: string | null | undefined,
  ): Promise<void> {
    if (!assigneeId) return;

    await this.access.assertUsersCanSee(
      workspaceId,
      projectId,
      [assigneeId],
      'The assignee must be able to see this project.',
    );
  }

  /** Completed-subtask counts for a page of tasks, in one grouped query. */
  private async completedSubtaskCounts(taskIds: string[]): Promise<Map<string, number>> {
    if (taskIds.length === 0) return new Map();

    const rows = await this.prisma.task.groupBy({
      by: ['parentTaskId'],
      where: {
        parentTaskId: { in: taskIds },
        status: TaskStatus.DONE,
        archivedAt: null,
      },
      _count: { _all: true },
    });

    return new Map(
      rows
        .filter((row): row is typeof row & { parentTaskId: string } => row.parentTaskId !== null)
        .map((row) => [row.parentTaskId, row._count._all]),
    );
  }

  private async withSubtaskRollup(task: TaskWithRelations): Promise<Task> {
    const completed = await this.completedSubtaskCounts([task.id]);
    return toTaskDto(task, completed.get(task.id) ?? 0);
  }

  /** Tells someone they picked up work, and who gave it to them (themself included). */
  private async notifyAssignment(
    workspaceId: string,
    actorId: string,
    task: PrismaTask,
    previousAssigneeId: string | null,
  ): Promise<void> {
    await this.assignments.assigned({
      ref: taskRef(workspaceId, task),
      title: task.title,
      actorId,
      assigneeId: task.assigneeId,
      previousAssigneeId,
    });
  }
}
