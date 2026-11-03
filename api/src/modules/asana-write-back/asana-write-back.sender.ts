import { Injectable, Logger } from '@nestjs/common';
import {
  ActivityAction,
  ActivityEntity,
  AsanaWriteBackKind,
  AsanaWriteBackStatus,
  ImportSource,
  Prisma,
  type AsanaWriteBackChange,
} from '@prisma/client';

import { AppConfigService } from '../../config/app-config.service';
import { PrismaService } from '../../database/prisma.service';
import { AsanaApiClient, AsanaApiError } from '../../integrations/asana/asana-api.client';
import {
  AsanaWriteClient,
  AsanaWriteUncertainError,
  type AsanaSectionPlace,
  type AsanaTaskWrite,
} from '../../integrations/asana/asana-write.client';
import type { AsanaTask } from '../../integrations/asana/asana.types';
import { TASK_FIELDS } from '../asana-import/asana-import-run';

import { asanaComment, toAsanaHtml, type AsanaHtmlLookups } from './asana-html';
import { AsanaWriteBackLedger } from './asana-write-back.ledger';

/** Waits before each retry of a change Asana did not take for a reason that passes. */
export const RETRY_AFTER_MS = [30_000, 120_000, 600_000, 3_600_000] as const;
/** A send still going after this was stopped part way, by a restart. */
const STUCK_AFTER_MS = 10 * 60_000;
/** Sent, skipped and put-aside changes are kept this long, for the admin console. */
const KEEP_SETTLED_MS = 30 * 86_400_000;
/** Tasks one sweep queues at most; the next sweep takes the rest. */
const SWEEP_BATCH = 200;

const NOT_IN_ASANA = 'This task is not in Asana: it was made in CoreTask before sending was on.';
const UNCERTAIN =
  'Asana did not answer, so it may have taken this already. Look in Asana before trying again.';

const TASK_SELECT = {
  id: true,
  workspaceId: true,
  projectId: true,
  sectionId: true,
  parentTaskId: true,
  title: true,
  description: true,
  completedAt: true,
  assigneeId: true,
  dueDate: true,
  dueAt: true,
  startDate: true,
  startAt: true,
  position: true,
  archivedAt: true,
  assignee: { select: { name: true } },
} satisfies Prisma.TaskSelect;
type TaskRow = Prisma.TaskGetPayload<{ select: typeof TASK_SELECT }>;

/** What became of one change. */
interface Outcome {
  status: AsanaWriteBackStatus;
  reason?: string | null;
  detail?: Prisma.InputJsonValue;
  asanaGid?: string | null;
  asanaModifiedAt?: Date | null;
}

/** One field as CoreTask has it, Asana's way: for comparing, and for writing. */
interface Mine {
  value: string | boolean | null;
  write: AsanaTaskWrite;
  /** Why it cannot be sent at all. */
  skip?: string;
}

/**
 * Sends one task's changes to Asana, once they are due.
 *
 * Everything due for the task goes together, as the task is now: an edit and
 * a second edit a moment later are one write, and the order they were made in
 * does not matter. A field is written only when Asana still has what CoreTask
 * last read from it; if someone changed that field in Asana since, Asana's
 * value stays and the change is a conflict. Other fields still go.
 *
 * One task at a time (the queue runs one job at a time), through the same
 * per-token gate as the import.
 */
@Injectable()
export class AsanaWriteBackSender {
  private readonly logger = new Logger(AsanaWriteBackSender.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: AsanaWriteBackLedger,
    private readonly reader: AsanaApiClient,
    private readonly writer: AsanaWriteClient,
    private readonly config: AppConfigService,
  ) {}

  /** Sends what is due for the task. Returns how many changes it settled. */
  async send(taskId: string): Promise<number> {
    if (!this.config.asana.enabled) return 0;

    const due = await this.prisma.asanaWriteBackChange.findMany({
      where: { taskId, status: AsanaWriteBackStatus.PENDING, nextAttemptAt: { lte: new Date() } },
      orderBy: { createdAt: 'asc' },
    });
    if (due.length === 0) return 0;
    const { workspaceId } = due[0]!;

    // Read again, not from the cache: a switch turned off must stop the next send.
    const settings = await this.prisma.asanaWriteBack.findUnique({ where: { workspaceId } });
    if (!settings?.enabled) return 0;
    this.ledger.forget(workspaceId);
    const inScope = await Promise.all(
      due.map((change) => this.ledger.covers(workspaceId, change.projectId)),
    );
    // A project taken off the list holds its changes, as switching off does.
    const changes = due.filter((_, index) => inScope[index]);
    if (changes.length === 0) return 0;

    const ids = changes.map((change) => change.id);
    await this.prisma.asanaWriteBackChange.updateMany({
      where: { id: { in: ids }, status: AsanaWriteBackStatus.PENDING },
      data: {
        status: AsanaWriteBackStatus.SENDING,
        sendStartedAt: new Date(),
        attempts: { increment: 1 },
      },
    });
    this.ledger.forget(workspaceId);

    const outcomes = new Map<string, Outcome>();
    try {
      if (!settings.actorGid) await this.rememberActor(workspaceId);
      await this.sendChanges(taskId, changes, outcomes);
    } catch (error) {
      for (const change of changes) {
        if (!outcomes.has(change.id)) outcomes.set(change.id, this.failure(change, error));
      }
      this.logger.warn(
        { taskId, err: error instanceof Error ? error.message : String(error) },
        'A change for Asana was not sent',
      );
    } finally {
      await this.settle(workspaceId, taskId, changes, outcomes);
      this.ledger.forget(workspaceId);
    }
    return outcomes.size;
  }

  /**
   * The tasks with changes due — retries whose wait is over, and any whose
   * job was lost — after putting right sends a restart stopped part way, and
   * dropping rows nobody needs any more.
   */
  async sweep(): Promise<string[]> {
    const now = Date.now();
    const stuck = await this.prisma.asanaWriteBackChange.findMany({
      where: {
        status: AsanaWriteBackStatus.SENDING,
        sendStartedAt: { lt: new Date(now - STUCK_AFTER_MS) },
      },
      select: { id: true, kind: true },
    });
    for (const change of stuck) {
      await this.prisma.asanaWriteBackChange.update({
        where: { id: change.id },
        data: repeatable(change)
          ? { status: AsanaWriteBackStatus.PENDING, nextAttemptAt: new Date() }
          : { status: AsanaWriteBackStatus.FAILED, reason: UNCERTAIN, sentAt: new Date() },
      });
    }

    await this.prisma.asanaWriteBackChange.deleteMany({
      where: {
        status: {
          in: [
            AsanaWriteBackStatus.SENT,
            AsanaWriteBackStatus.SKIPPED,
            AsanaWriteBackStatus.DISMISSED,
          ],
        },
        updatedAt: { lt: new Date(now - KEEP_SETTLED_MS) },
      },
    });

    const due = await this.prisma.asanaWriteBackChange.findMany({
      where: {
        status: AsanaWriteBackStatus.PENDING,
        nextAttemptAt: { lte: new Date(now) },
        workspace: { asanaWriteBack: { enabled: true } },
      },
      distinct: ['taskId'],
      select: { taskId: true },
      take: SWEEP_BATCH,
    });
    return due.map((row) => row.taskId);
  }

  private async sendChanges(
    taskId: string,
    changes: AsanaWriteBackChange[],
    outcomes: Map<string, Outcome>,
  ): Promise<void> {
    const task = await this.prisma.task.findUnique({ where: { id: taskId }, select: TASK_SELECT });
    if (!task) {
      for (const change of changes) {
        outcomes.set(change.id, {
          status: AsanaWriteBackStatus.SKIPPED,
          reason: 'The task is gone.',
        });
      }
      return;
    }
    const of = (kind: AsanaWriteBackKind) => changes.filter((change) => change.kind === kind);
    const creates = of(AsanaWriteBackKind.CREATE_TASK);
    const updates = of(AsanaWriteBackKind.UPDATE_TASK);
    const moves = of(AsanaWriteBackKind.MOVE_TASK);
    const comments = of(AsanaWriteBackKind.ADD_COMMENT);

    let gid = await this.gidOf(task.workspaceId, 'task', task.id);
    if (creates.length > 0) {
      if (!gid && task.archivedAt) {
        for (const change of changes) {
          outcomes.set(change.id, {
            status: AsanaWriteBackStatus.SKIPPED,
            reason: 'Deleted in CoreTask before it reached Asana.',
          });
        }
        return;
      }
      if (!gid) {
        const made = await this.create(task, creates, outcomes);
        if (!made) {
          for (const change of [...updates, ...moves, ...comments]) {
            outcomes.set(change.id, {
              status: AsanaWriteBackStatus.SKIPPED,
              reason: 'The task could not be made in Asana.',
            });
          }
          return;
        }
        gid = made;
        // Made as it is now, so the edits and moves since are in it already.
        for (const change of [...updates, ...moves]) {
          outcomes.set(change.id, { status: AsanaWriteBackStatus.SENT, asanaGid: gid });
        }
      } else {
        for (const change of creates) {
          outcomes.set(change.id, { status: AsanaWriteBackStatus.SENT, asanaGid: gid });
        }
      }
    }

    if (!gid) {
      for (const change of changes) {
        outcomes.set(change.id, { status: AsanaWriteBackStatus.SKIPPED, reason: NOT_IN_ASANA });
      }
      return;
    }

    const pendingUpdates = updates.filter((change) => !outcomes.has(change.id));
    const pendingMoves = moves.filter((change) => !outcomes.has(change.id));
    if (pendingUpdates.length > 0 || pendingMoves.length > 0) {
      await this.update(task, gid, pendingUpdates, pendingMoves, outcomes);
    }
    for (const change of comments) {
      outcomes.set(change.id, await this.comment(task, gid, change));
    }
  }

  // -------------------------------------------------------------------------
  // Creating
  // -------------------------------------------------------------------------

  /** Makes the task in Asana. Its gid, or null when it cannot be made there. */
  private async create(
    task: TaskRow,
    creates: AsanaWriteBackChange[],
    outcomes: Map<string, Outcome>,
  ): Promise<string | null> {
    const skip = (reason: string) => {
      for (const change of creates) {
        outcomes.set(change.id, { status: AsanaWriteBackStatus.SKIPPED, reason });
      }
      return null;
    };
    const parentGid = task.parentTaskId
      ? await this.gidOf(task.workspaceId, 'task', task.parentTaskId)
      : null;
    if (task.parentTaskId && !parentGid) return skip('Its parent task is not in Asana.');
    const projectGid = task.projectId
      ? await this.gidOf(task.workspaceId, 'project', task.projectId)
      : null;
    if (!task.parentTaskId && !projectGid) return skip('Its project is not in Asana.');

    const notes: string[] = [];
    const data: AsanaTaskWrite = {
      name: task.title,
      html_notes: toAsanaHtml(task.description, await this.lookups(task)),
      completed: task.completedAt !== null,
    };
    const assignee = await this.mine(task, 'assignee');
    if (assignee.skip) notes.push(assignee.skip);
    else Object.assign(data, assignee.write);
    const due = await this.mine(task, 'due');
    Object.assign(data, due.write);
    const start = await this.mine(task, 'start');
    if (start.skip) notes.push(start.skip);
    else Object.assign(data, start.write);

    // Made straight in its section. Made at the top of the project and moved
    // after, it would pass through the first section, and that section's
    // rules in Asana would run on it.
    const sectionGid =
      !parentGid && task.sectionId
        ? await this.gidOf(task.workspaceId, 'section', task.sectionId)
        : null;
    const made = parentGid
      ? await this.writer.createSubtask(parentGid, data, TASK_FIELDS)
      : await this.writer.createTask(
          sectionGid
            ? { ...data, memberships: [{ project: projectGid!, section: sectionGid }] }
            : { ...data, projects: [projectGid!] },
          TASK_FIELDS,
        );

    // The ref and the change's end in one write: from here the import knows
    // Asana's copy for this task, and never makes a second one from it.
    const sentAt = new Date();
    await this.prisma.$transaction([
      this.refUpsert(task.workspaceId, 'task', made.gid, task.id, made),
      this.prisma.asanaWriteBackChange.updateMany({
        where: { id: { in: creates.map((change) => change.id) } },
        data: {
          status: AsanaWriteBackStatus.SENT,
          asanaGid: made.gid,
          sentAt,
          asanaModifiedAt: instant(made.modified_at),
        },
      }),
    ]);
    this.ledger.forget(task.workspaceId);

    // In CoreTask's order within the section. Asana's docs are of two minds
    // about `memberships` on a new task; one that came back outside the
    // project goes into it now, into that section.
    if (sectionGid && task.projectId && task.sectionId) {
      try {
        if (made.memberships?.some((m) => m.project?.gid === projectGid)) {
          const place = await this.neighbour(task, task.projectId, task.sectionId);
          if (place.insert_after || place.insert_before) {
            await this.place(task, made.gid, task.projectId, task.sectionId, projectGid!, made);
          }
        } else {
          await this.writer.addToProject(made.gid, projectGid!, {
            section: sectionGid,
            ...(await this.neighbour(task, task.projectId, task.sectionId)),
          });
          await this.refUpsert(task.workspaceId, 'task', made.gid, task.id, {
            ...made,
            memberships: [{ project: { gid: projectGid! }, section: { gid: sectionGid } }],
          });
        }
      } catch (error) {
        notes.push(`Made in Asana, but not put in its place there: ${describe(error)}`);
      }
    }

    for (const change of creates) {
      outcomes.set(change.id, {
        status: AsanaWriteBackStatus.SENT,
        asanaGid: made.gid,
        asanaModifiedAt: instant(made.modified_at),
        reason: notes.length ? notes.join(' ') : null,
      });
    }
    return made.gid;
  }

  // -------------------------------------------------------------------------
  // Fields and sections
  // -------------------------------------------------------------------------

  private async update(
    task: TaskRow,
    gid: string,
    updates: AsanaWriteBackChange[],
    moves: AsanaWriteBackChange[],
    outcomes: Map<string, Outcome>,
  ): Promise<void> {
    const fresh = await this.reader.get<AsanaTask>(`/tasks/${gid}`, { opt_fields: TASK_FIELDS });
    const kept = await this.snapshotOf(task.workspaceId, gid);

    const wanted = [...new Set(updates.flatMap((change) => change.fields))];
    const write: AsanaTaskWrite = {};
    const conflicts: Record<string, { coretask: unknown; asana: unknown }> = {};
    const skipped: Record<string, string> = {};

    for (const field of wanted) {
      const mine = await this.mine(task, field);
      if (mine.skip) {
        skipped[field] = mine.skip;
        continue;
      }
      const theirs = asanaValue(fresh, field);
      // Already so in Asana. A description is written again regardless: the
      // two sides' markup never matches word for word.
      if (field !== 'notes' && same(theirs, mine.value)) continue;
      if (kept && !same(theirs, asanaValue(kept, field))) {
        conflicts[field] = { coretask: mine.value, asana: theirs };
        continue;
      }
      Object.assign(write, mine.write);
    }

    let latest = fresh;
    if (Object.keys(write).length > 0) {
      latest = await this.writeFields(task, gid, write);
    }

    const moveConflicts: Record<string, { coretask: unknown; asana: unknown }> = {};
    const moveSkipped: string[] = [];
    for (const projectId of [...new Set(moves.map((change) => change.projectId))]) {
      const projectGid = await this.gidOf(task.workspaceId, 'project', projectId);
      const sectionId = await this.sectionIn(task, projectId);
      const sectionGid = sectionId
        ? await this.gidOf(task.workspaceId, 'section', sectionId)
        : null;
      if (!projectGid || !sectionGid) {
        moveSkipped.push('Its section is not in Asana.');
        continue;
      }
      const theirs = sectionOf(fresh, projectGid);
      if (kept && theirs !== sectionOf(kept, projectGid) && theirs !== sectionGid) {
        moveConflicts.section = { coretask: sectionGid, asana: theirs };
        continue;
      }
      await this.place(task, gid, projectId, sectionId!, projectGid, latest);
    }

    const modifiedAt = instant(latest.modified_at);
    for (const change of updates) {
      outcomes.set(change.id, fieldOutcome(change.fields, conflicts, skipped, gid, modifiedAt));
    }
    for (const change of moves) {
      outcomes.set(
        change.id,
        moveConflicts.section
          ? {
              status: AsanaWriteBackStatus.CONFLICT,
              reason: 'Someone moved it in Asana first, so it stays where Asana has it.',
              detail: moveConflicts as Prisma.InputJsonValue,
              asanaGid: gid,
            }
          : moveSkipped.length > 0
            ? { status: AsanaWriteBackStatus.SKIPPED, reason: moveSkipped[0], asanaGid: gid }
            : { status: AsanaWriteBackStatus.SENT, asanaGid: gid, asanaModifiedAt: modifiedAt },
      );
    }
  }

  /** The write, and the ref's copy of the task replaced with Asana's answer. */
  private async writeFields(task: TaskRow, gid: string, write: AsanaTaskWrite): Promise<AsanaTask> {
    let written: AsanaTask;
    try {
      written = await this.writer.updateTask(gid, write, TASK_FIELDS);
    } catch (error) {
      // Markup Asana would not take: the words alone, rather than nothing.
      if (!(error instanceof AsanaApiError) || error.status !== 400 || !write.html_notes) {
        throw error;
      }
      const { html_notes: _markup, ...rest } = write;
      written = await this.writer.updateTask(
        gid,
        { ...rest, notes: plainText(task.description) },
        TASK_FIELDS,
      );
    }
    await this.refUpsert(task.workspaceId, 'task', gid, task.id, written);
    return written;
  }

  /**
   * Into a section of a project, after the task above it in CoreTask's order
   * (or before the one below, when the one above is not in Asana).
   */
  private async place(
    task: TaskRow,
    gid: string,
    projectId: string,
    sectionId: string,
    projectGid: string,
    copy: AsanaTask,
  ): Promise<void> {
    const sectionGid = await this.gidOf(task.workspaceId, 'section', sectionId);
    if (!sectionGid) return;
    await this.writer.addToSection(
      sectionGid,
      gid,
      await this.neighbour(task, projectId, sectionId),
    );

    // Asana answers a move with nothing; the ref's copy says where it went, so
    // the next change to it compares with that.
    const memberships = (copy.memberships ?? []).filter((m) => m.project?.gid !== projectGid);
    memberships.push({ project: { gid: projectGid }, section: { gid: sectionGid } });
    await this.refUpsert(task.workspaceId, 'task', gid, task.id, { ...copy, memberships });
  }

  private async neighbour(
    task: TaskRow,
    projectId: string,
    sectionId: string,
  ): Promise<AsanaSectionPlace> {
    const position =
      projectId === task.projectId
        ? task.position
        : ((
            await this.prisma.taskProject.findUnique({
              where: { taskId_projectId: { taskId: task.id, projectId } },
              select: { position: true },
            })
          )?.position ?? null);
    if (position === null) return {};

    const siblings = (direction: 'lt' | 'gt') =>
      projectId === task.projectId
        ? this.prisma.task.findMany({
            where: {
              projectId,
              sectionId,
              parentTaskId: null,
              archivedAt: null,
              id: { not: task.id },
              position: { [direction]: position },
            },
            orderBy: { position: direction === 'lt' ? 'desc' : 'asc' },
            take: 5,
            select: { id: true },
          })
        : this.prisma.taskProject
            .findMany({
              where: {
                projectId,
                sectionId,
                taskId: { not: task.id },
                position: { [direction]: position },
              },
              orderBy: { position: direction === 'lt' ? 'desc' : 'asc' },
              take: 5,
              select: { taskId: true },
            })
            .then((rows) => rows.map((row) => ({ id: row.taskId })));

    for (const above of await siblings('lt')) {
      const aboveGid = await this.gidOf(task.workspaceId, 'task', above.id);
      if (aboveGid) return { insert_after: aboveGid };
    }
    for (const below of await siblings('gt')) {
      const belowGid = await this.gidOf(task.workspaceId, 'task', below.id);
      if (belowGid) return { insert_before: belowGid };
    }
    return {};
  }

  private async sectionIn(task: TaskRow, projectId: string): Promise<string | null> {
    if (projectId === task.projectId) return task.sectionId;
    const link = await this.prisma.taskProject.findUnique({
      where: { taskId_projectId: { taskId: task.id, projectId } },
      select: { sectionId: true },
    });
    return link?.sectionId ?? null;
  }

  // -------------------------------------------------------------------------
  // Comments
  // -------------------------------------------------------------------------

  private async comment(
    task: TaskRow,
    gid: string,
    change: AsanaWriteBackChange,
  ): Promise<Outcome> {
    const comment = change.commentId
      ? await this.prisma.comment.findUnique({
          where: { id: change.commentId },
          select: { id: true, body: true, deletedAt: true, author: { select: { name: true } } },
        })
      : null;
    if (!comment || comment.deletedAt) {
      return {
        status: AsanaWriteBackStatus.SKIPPED,
        reason: 'Deleted in CoreTask before it reached Asana.',
      };
    }

    const story = await this.writer.addComment(
      gid,
      asanaComment(
        comment.body,
        comment.author?.name ?? 'Someone',
        await this.lookups(task, comment.body),
      ),
    );
    // Asana's copy is this comment: the import leaves CoreTask's as it is.
    await this.refUpsert(task.workspaceId, 'story', story.gid, comment.id, {
      ...story,
      origin: 'coretask',
    });
    return { status: AsanaWriteBackStatus.SENT, asanaGid: story.gid };
  }

  // -------------------------------------------------------------------------
  // CoreTask's values, Asana's way
  // -------------------------------------------------------------------------

  private async mine(task: TaskRow, field: string): Promise<Mine> {
    switch (field) {
      case 'name':
        return { value: task.title, write: { name: task.title } };
      case 'notes': {
        const html = toAsanaHtml(task.description, await this.lookups(task));
        return { value: html, write: { html_notes: html } };
      }
      case 'completed': {
        const completed = task.completedAt !== null;
        return { value: completed, write: { completed } };
      }
      case 'assignee': {
        if (!task.assigneeId) return { value: null, write: { assignee: null } };
        const gid = await this.gidOf(task.workspaceId, 'user', task.assigneeId);
        if (!gid) {
          return {
            value: null,
            write: {},
            skip: `${task.assignee?.name ?? 'The assignee'} is not in Asana, so Asana keeps its assignee.`,
          };
        }
        return { value: gid, write: { assignee: gid } };
      }
      case 'due': {
        if (task.dueAt)
          return { value: task.dueAt.toISOString(), write: { due_at: task.dueAt.toISOString() } };
        if (task.dueDate) {
          const day = calendarDay(task.dueDate);
          return { value: day, write: { due_on: day } };
        }
        return { value: null, write: { due_on: null } };
      }
      case 'start': {
        if (!task.startAt && !task.startDate) return { value: null, write: { start_on: null } };
        if (!task.dueAt && !task.dueDate) {
          return { value: null, write: {}, skip: 'Asana needs a due date for a start date.' };
        }
        if (task.startAt) {
          return {
            value: task.startAt.toISOString(),
            write: { start_at: task.startAt.toISOString() },
          };
        }
        const day = calendarDay(task.startDate!);
        return { value: day, write: { start_on: day } };
      }
      default:
        return { value: null, write: {}, skip: `CoreTask does not send ${field} to Asana yet.` };
    }
  }

  /** The people and files a text names, by their Asana gids. */
  private async lookups(task: TaskRow, html = task.description ?? ''): Promise<AsanaHtmlLookups> {
    const people = [...html.matchAll(/data-mention="([0-9a-f-]{36})"/g)].map((m) => m[1]!);
    const files = [...html.matchAll(/data-attachment="([0-9a-f-]{36})"/g)].map((m) => m[1]!);
    const [userRefs, fileRefs] = await Promise.all([
      this.refsOf(task.workspaceId, 'user', people),
      this.refsOf(task.workspaceId, 'attachment', files),
    ]);
    return { person: (id) => userRefs.get(id), attachment: (id) => fileRefs.get(id) };
  }

  // -------------------------------------------------------------------------
  // Refs
  // -------------------------------------------------------------------------

  private async gidOf(
    workspaceId: string,
    entityType: string,
    entityId: string,
  ): Promise<string | null> {
    const ref = await this.prisma.externalRef.findFirst({
      where: {
        workspaceId,
        source: ImportSource.ASANA,
        entityType,
        entityId,
        sourceDeletedAt: null,
      },
      select: { externalId: true },
    });
    return ref?.externalId ?? null;
  }

  private async refsOf(
    workspaceId: string,
    entityType: string,
    entityIds: string[],
  ): Promise<Map<string, string>> {
    if (entityIds.length === 0) return new Map();
    const refs = await this.prisma.externalRef.findMany({
      where: { workspaceId, source: ImportSource.ASANA, entityType, entityId: { in: entityIds } },
      select: { entityId: true, externalId: true },
    });
    return new Map(refs.map((ref) => [ref.entityId, ref.externalId]));
  }

  private async snapshotOf(workspaceId: string, gid: string): Promise<Partial<AsanaTask> | null> {
    const ref = await this.prisma.externalRef.findUnique({
      where: {
        workspaceId_source_entityType_externalId: {
          workspaceId,
          source: ImportSource.ASANA,
          entityType: 'task',
          externalId: gid,
        },
      },
      select: { snapshot: true },
    });
    const snapshot = ref?.snapshot;
    return snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot)
      ? (snapshot as Partial<AsanaTask>)
      : null;
  }

  private refUpsert(
    workspaceId: string,
    entityType: string,
    externalId: string,
    entityId: string,
    snapshot: unknown,
  ) {
    const json = snapshot as Prisma.InputJsonValue;
    return this.prisma.externalRef.upsert({
      where: {
        workspaceId_source_entityType_externalId: {
          workspaceId,
          source: ImportSource.ASANA,
          entityType,
          externalId,
        },
      },
      create: {
        workspaceId,
        source: ImportSource.ASANA,
        entityType,
        externalId,
        entityId,
        snapshot: json,
      },
      update: { entityId, snapshot: json },
    });
  }

  /** The Asana account behind the token: every write is credited to it. */
  private async rememberActor(workspaceId: string): Promise<void> {
    const me = await this.reader.get<{ gid: string }>('/users/me', { opt_fields: 'gid' });
    await this.prisma.asanaWriteBack.update({ where: { workspaceId }, data: { actorGid: me.gid } });
  }

  // -------------------------------------------------------------------------
  // Outcomes
  // -------------------------------------------------------------------------

  /** A change Asana refused, or that did not get there, and what to do next. */
  private failure(change: AsanaWriteBackChange, error: unknown): Outcome {
    if (error instanceof AsanaWriteUncertainError && !repeatable(change)) {
      return { status: AsanaWriteBackStatus.FAILED, reason: UNCERTAIN };
    }
    if (error instanceof AsanaApiError && error.status >= 400 && error.status < 500) {
      return { status: AsanaWriteBackStatus.FAILED, reason: clip(error.message) };
    }
    // Asana down, the network, or this side: tried again, a few times.
    const wait = RETRY_AFTER_MS[change.attempts];
    if (wait === undefined) {
      return { status: AsanaWriteBackStatus.FAILED, reason: clip(describe(error)) };
    }
    return { status: AsanaWriteBackStatus.PENDING, reason: clip(describe(error)) };
  }

  private async settle(
    workspaceId: string,
    taskId: string,
    changes: AsanaWriteBackChange[],
    outcomes: Map<string, Outcome>,
  ): Promise<void> {
    const now = new Date();
    const writes = changes.map((change) => {
      const outcome = outcomes.get(change.id) ?? {
        status: AsanaWriteBackStatus.PENDING,
        reason: 'Stopped before it was sent.',
      };
      const retry = outcome.status === AsanaWriteBackStatus.PENDING;
      return this.prisma.asanaWriteBackChange.update({
        where: { id: change.id },
        data: {
          status: outcome.status,
          reason: outcome.reason ?? null,
          ...(outcome.detail !== undefined ? { detail: outcome.detail } : {}),
          ...(outcome.asanaGid ? { asanaGid: outcome.asanaGid } : {}),
          ...(outcome.asanaModifiedAt ? { asanaModifiedAt: outcome.asanaModifiedAt } : {}),
          ...(retry
            ? { nextAttemptAt: new Date(now.getTime() + (RETRY_AFTER_MS[change.attempts] ?? 0)) }
            : { sentAt: now }),
        },
      });
    });
    await this.prisma.$transaction(writes);

    const settled = [...outcomes.values()];
    const sent = settled.filter((o) => o.status === AsanaWriteBackStatus.SENT).length;
    const failed = settled.filter((o) => o.status === AsanaWriteBackStatus.FAILED);
    const settings = await this.prisma.asanaWriteBack.findUnique({ where: { workspaceId } });
    if (!settings) return;
    const today = now.toISOString().slice(0, 10);
    const sameDay = settings.countedOn?.toISOString().slice(0, 10) === today;
    await this.prisma.asanaWriteBack.update({
      where: { workspaceId },
      data: {
        ...(sent > 0
          ? {
              lastSentAt: now,
              sentToday: (sameDay ? settings.sentToday : 0) + sent,
              countedOn: new Date(today),
            }
          : {}),
        ...(failed[0]
          ? { lastError: failed[0].reason ?? 'Asana refused a change.', lastErrorAt: now }
          : sent > 0
            ? { lastError: null }
            : {}),
      },
    });

    // The person who made the change sees it went nowhere, on the task itself.
    if (failed[0]) {
      const task = await this.prisma.task.findUnique({
        where: { id: taskId },
        select: { projectId: true },
      });
      await this.prisma.activityLog.create({
        data: {
          workspaceId,
          actorId: null,
          action: ActivityAction.UPDATED,
          entity: ActivityEntity.TASK,
          entityId: taskId,
          projectId: task?.projectId ?? null,
          summary: clip(
            `Couldn't update Asana: ${failed[0].reason ?? 'Asana refused the change.'}`,
          ),
          metadata: { source: 'asana-write-back' },
        },
      });
    }
  }
}

/** One update's end, from what became of each of its fields. */
function fieldOutcome(
  fields: string[],
  conflicts: Record<string, { coretask: unknown; asana: unknown }>,
  skipped: Record<string, string>,
  gid: string,
  modifiedAt: Date | null,
): Outcome {
  const clashed = fields.filter((field) => conflicts[field]);
  if (clashed.length > 0) {
    return {
      status: AsanaWriteBackStatus.CONFLICT,
      reason: `Changed in Asana first, so Asana's stays: ${clashed.map(fieldName).join(', ')}.`,
      detail: Object.fromEntries(
        clashed.map((field) => [field, conflicts[field]]),
      ) as Prisma.InputJsonValue,
      asanaGid: gid,
    };
  }
  const notSent = fields.filter((field) => skipped[field]);
  if (notSent.length === fields.length) {
    return { status: AsanaWriteBackStatus.SKIPPED, reason: skipped[notSent[0]!], asanaGid: gid };
  }
  return {
    status: AsanaWriteBackStatus.SENT,
    reason: notSent.length ? notSent.map((field) => skipped[field]).join(' ') : null,
    asanaGid: gid,
    asanaModifiedAt: modifiedAt,
  };
}

/** An Asana field's value on a task, the way CoreTask's is put for comparing. */
function asanaValue(task: Partial<AsanaTask>, field: string): string | boolean | null {
  switch (field) {
    case 'name':
      return task.name ?? null;
    case 'notes':
      return task.html_notes ?? null;
    case 'completed':
      return Boolean(task.completed);
    case 'assignee':
      return task.assignee?.gid ?? null;
    case 'due':
      return task.due_at ? new Date(task.due_at).toISOString() : (task.due_on ?? null);
    case 'start':
      return task.start_at ? new Date(task.start_at).toISOString() : (task.start_on ?? null);
    default:
      return null;
  }
}

function sectionOf(task: Partial<AsanaTask>, projectGid: string): string | null {
  return task.memberships?.find((m) => m.project?.gid === projectGid)?.section?.gid ?? null;
}

function same(a: unknown, b: unknown): boolean {
  return (a ?? null) === (b ?? null);
}

/** Whether a write may go again after an unclear answer: an update, not something new. */
function repeatable(change: Pick<AsanaWriteBackChange, 'kind'>): boolean {
  return (
    change.kind === AsanaWriteBackKind.UPDATE_TASK || change.kind === AsanaWriteBackKind.MOVE_TASK
  );
}

const FIELD_NAMES: Record<string, string> = {
  name: 'name',
  notes: 'description',
  completed: 'completion',
  assignee: 'assignee',
  due: 'due date',
  start: 'start date',
};

function fieldName(field: string): string {
  return FIELD_NAMES[field] ?? field;
}

function calendarDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function instant(value: string | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function plainText(html: string | null): string {
  return (html ?? '')
    .replace(/<\/(p|li|h[1-6]|blockquote|pre)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function clip(text: string): string {
  return text.length > 500 ? `${text.slice(0, 497)}...` : text;
}
