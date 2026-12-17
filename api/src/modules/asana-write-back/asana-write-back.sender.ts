import { randomUUID } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import {
  ActivityAction,
  ActivityEntity,
  AttachmentStatus,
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
  type AsanaFieldWrite,
  type AsanaSectionPlace,
  type AsanaTaskWrite,
} from '../../integrations/asana/asana-write.client';
import type { AsanaTask } from '../../integrations/asana/asana.types';
import { StorageService } from '../../integrations/storage/storage.service';
import { TASK_FIELDS } from '../asana-import/asana-import-run';

import { asanaComment, toAsanaHtml, type AsanaHtmlLookups } from './asana-html';
import { AsanaWriteBackLedger, customFieldId, TAGS } from './asana-write-back.ledger';

/** Waits before each retry of a change Asana did not take for a reason that passes. */
export const RETRY_AFTER_MS = [30_000, 120_000, 600_000, 3_600_000] as const;
/** The largest file Asana takes. */
const ASANA_MAX_FILE_BYTES = 100 * 1024 * 1024;
/** A send still going after this was stopped part way, by a restart. */
const STUCK_AFTER_MS = 10 * 60_000;
/** Sent, skipped and put-aside changes are kept this long, for the admin console. */
const KEEP_SETTLED_MS = 30 * 86_400_000;
/** Tasks one sweep queues at most; the next sweep takes the rest. */
const SWEEP_BATCH = 200;
/** How often a sweep looks for tasks Asana has never had, and how many it queues at once. */
const STRAYS_EVERY_MS = 10 * 60_000;
const STRAYS_BATCH = 20;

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

/** One custom field's value as CoreTask has it, Asana's way; or why it cannot go. */
type MineField =
  | { gid: string; value: string | number | null; write: AsanaFieldWrite; skip?: undefined }
  | { skip: string };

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
  /** When the last sweep looked for tasks Asana has never had. */
  private straysAt = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: AsanaWriteBackLedger,
    private readonly reader: AsanaApiClient,
    private readonly writer: AsanaWriteClient,
    private readonly config: AppConfigService,
    private readonly storage: StorageService,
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
    const adopted = await this.adopt(taskId, changes);
    if (adopted) changes.push(adopted);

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
    try {
      await this.queueStrays(now);
    } catch (error) {
      // Looked for again next time; the changes already due still go.
      this.logger.warn(
        { err: error instanceof Error ? error.message : String(error) },
        'Could not look for tasks Asana has never had',
      );
    }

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

  /**
   * Tasks in a sending project that Asana has never had, made here before
   * sending was on or while their project was left out, each get a create of
   * their own: every task there ends up in Asana too, whether or not anyone
   * edits it again. A subtask waits until its parent is in Asana; a task
   * whose earlier create failed (Asana may have it) or was put aside is left
   * to a person. At most every few minutes, a few at a time.
   */
  private async queueStrays(now: number): Promise<number> {
    if (now - this.straysAt < STRAYS_EVERY_MS) return 0;
    this.straysAt = now;

    const settings = await this.prisma.asanaWriteBack.findMany({
      where: { enabled: true },
      select: { workspaceId: true },
    });
    let queued = 0;
    for (const { workspaceId } of settings) {
      const rows = await this.prisma.$queryRaw<{ id: string; projectId: string }[]>`
        SELECT t.id, t."projectId"
        FROM tasks t
        WHERE t."workspaceId" = ${workspaceId}::uuid
          AND t."archivedAt" IS NULL
          AND t."parentTicketId" IS NULL
          AND t."projectId" IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM external_refs p
            WHERE p."workspaceId" = t."workspaceId" AND p.source = 'ASANA'
              AND p."entityType" = 'project' AND p."entityId" = t."projectId")
          AND NOT EXISTS (
            SELECT 1 FROM external_refs r
            WHERE r."workspaceId" = t."workspaceId" AND r.source = 'ASANA'
              AND r."entityType" = 'task' AND r."entityId" = t.id)
          AND NOT EXISTS (
            SELECT 1 FROM asana_write_backs w
            WHERE w."taskId" = t.id AND w.kind = 'CREATE_TASK'
              AND (w.status <> 'SKIPPED' OR w."createdAt" > now() - interval '1 day'))
          AND (t."parentTaskId" IS NULL OR EXISTS (
            SELECT 1 FROM external_refs pr
            WHERE pr."workspaceId" = t."workspaceId" AND pr.source = 'ASANA'
              AND pr."entityType" = 'task' AND pr."entityId" = t."parentTaskId"))
        ORDER BY t."createdAt"
        LIMIT ${STRAYS_BATCH}`;
      for (const row of rows) {
        if (!(await this.ledger.covers(workspaceId, row.projectId))) continue;
        await this.prisma.asanaWriteBackChange.create({
          data: {
            workspaceId,
            projectId: row.projectId,
            taskId: row.id,
            kind: AsanaWriteBackKind.CREATE_TASK,
            eventId: randomUUID(),
            // Due in this sweep, which reads what is due as of when it began.
            nextAttemptAt: new Date(now),
          },
        });
        queued += 1;
      }
      if (rows.length > 0) this.ledger.forget(workspaceId);
    }
    if (queued > 0) this.logger.log({ queued }, 'Queued tasks Asana has never had');
    return queued;
  }

  /**
   * A create to go with the changes of a task Asana has never had, made here
   * before sending was on: it is made in Asana now, as it is, and what
   * changed since is in it already. A create of its own, so a failure is kept
   * and seen, and live sync, reading the new task back, waits for it rather
   * than bringing it across a second time. Not for a task that has had a
   * create, whatever became of it (a failed one may have reached Asana),
   * unless that one was skipped: its parent or project was not in Asana then.
   */
  private async adopt(
    taskId: string,
    changes: readonly AsanaWriteBackChange[],
  ): Promise<AsanaWriteBackChange | null> {
    const first = changes[0];
    const settled = changes.some(
      (change) =>
        change.kind === AsanaWriteBackKind.CREATE_TASK ||
        change.kind === AsanaWriteBackKind.ARCHIVE_TASK,
    );
    if (!first || settled) return null;
    if (await this.gidOf(first.workspaceId, 'task', taskId)) return null;
    const task = await this.prisma.task.findUnique({
      where: { id: taskId },
      select: { archivedAt: true, parentTicketId: true },
    });
    if (!task || task.archivedAt || task.parentTicketId) return null;
    const earlier = await this.prisma.asanaWriteBackChange.findFirst({
      where: {
        taskId,
        kind: AsanaWriteBackKind.CREATE_TASK,
        status: { not: AsanaWriteBackStatus.SKIPPED },
      },
      select: { id: true },
    });
    if (earlier) return null;
    return this.prisma.asanaWriteBackChange.create({
      data: {
        workspaceId: first.workspaceId,
        projectId: first.projectId,
        taskId,
        kind: AsanaWriteBackKind.CREATE_TASK,
        eventId: randomUUID(),
      },
    });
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
    const files = of(AsanaWriteBackKind.ADD_ATTACHMENT);
    const archives = of(AsanaWriteBackKind.ARCHIVE_TASK);

    let gid = await this.gidOf(task.workspaceId, 'task', task.id);
    if (archives.length > 0) {
      // Restored again before the send: Asana's copy stays, and the rest of
      // what changed goes out as usual.
      if (!task.archivedAt) {
        for (const change of archives) {
          outcomes.set(change.id, {
            status: AsanaWriteBackStatus.SKIPPED,
            reason: 'Restored in CoreTask before it was sent.',
          });
        }
      } else {
        // Nothing else is worth sending to a task on its way to the trash.
        if (gid) await this.writer.deleteTask(gid);
        for (const change of changes) {
          outcomes.set(
            change.id,
            change.kind === AsanaWriteBackKind.ARCHIVE_TASK && gid
              ? { status: AsanaWriteBackStatus.SENT, asanaGid: gid }
              : {
                  status: AsanaWriteBackStatus.SKIPPED,
                  reason: gid ? 'Archived in CoreTask before it was sent.' : NOT_IN_ASANA,
                },
          );
        }
        return;
      }
    }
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
          for (const change of [...updates, ...moves, ...comments, ...files]) {
            outcomes.set(change.id, {
              status: AsanaWriteBackStatus.SKIPPED,
              reason: 'The task could not be made in Asana.',
            });
          }
          return;
        }
        gid = made;
        // Made as it is now, so the edits and moves since are in it already.
        // Its custom fields and tags are not: those go below.
        for (const change of [...updates.filter(onlyTaskFields), ...moves]) {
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
    for (const change of files) {
      outcomes.set(change.id, await this.attach(task, gid, change));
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
            ? {
                ...data,
                // Asana takes `memberships` only beside the workspace: without
                // `projects` or a parent it has no other way to know it, and
                // refuses the task ("specify one of workspace, parent, projects").
                workspace: this.config.asana.workspaceGid!,
                memberships: [{ project: projectGid!, section: sectionGid }],
              }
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
      // Tags go one at a time, after the write.
      if (field === TAGS) continue;
      const fieldId = customFieldId(field);
      if (fieldId) {
        const mine = await this.mineField(task, fieldId);
        if (mine.skip !== undefined) {
          skipped[field] = mine.skip;
          continue;
        }
        const theirs = fieldValueOf(fresh, mine.gid);
        if (same(theirs, mine.value)) continue;
        if (kept && !same(theirs, fieldValueOf(kept, mine.gid))) {
          conflicts[field] = { coretask: mine.value, asana: theirs };
          continue;
        }
        write.custom_fields = { ...write.custom_fields, [mine.gid]: mine.write };
        continue;
      }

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
    if (wanted.includes(TAGS)) {
      const tags = await this.syncTags(task, gid, latest, kept);
      if (tags.conflict) conflicts[TAGS] = tags.conflict;
      latest = tags.copy;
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

  // -------------------------------------------------------------------------
  // Custom fields, tags and files
  // -------------------------------------------------------------------------

  /** A custom field's value as CoreTask has it, Asana's way. */
  private async mineField(task: TaskRow, fieldId: string): Promise<MineField> {
    const [field, ref, row] = await Promise.all([
      this.prisma.customField.findUnique({ where: { id: fieldId }, select: { name: true } }),
      this.prisma.externalRef.findFirst({
        where: {
          workspaceId: task.workspaceId,
          source: ImportSource.ASANA,
          entityType: 'custom_field',
          entityId: fieldId,
        },
        select: { externalId: true, snapshot: true },
      }),
      this.prisma.taskCustomFieldValue.findUnique({
        where: { taskId_customFieldId: { taskId: task.id, customFieldId: fieldId } },
      }),
    ]);
    const name = field?.name ?? 'This field';
    if (!ref) return { skip: `${name} is not in Asana.` };
    const gid = ref.externalId;
    const asanaType = (ref.snapshot as { resource_subtype?: string } | null)?.resource_subtype;

    const gidsOf = async (entityType: string, ids: readonly string[]) => {
      const refs = await this.refsOf(task.workspaceId, entityType, [...ids]);
      const gids = ids.map((id) => refs.get(id));
      return gids.every((one): one is string => Boolean(one)) ? [...gids].sort() : null;
    };

    switch (asanaType) {
      case 'text': {
        const text = row?.textValue?.trim() || null;
        return { gid, value: text, write: text };
      }
      case 'number': {
        const number = row?.numberValue == null ? null : Number(row.numberValue);
        return { gid, value: number, write: number };
      }
      case 'date': {
        const day = row?.dateValue ? calendarDay(row.dateValue) : null;
        return { gid, value: day, write: day ? { date: day } : null };
      }
      case 'enum':
      case 'multi_enum': {
        const options = await gidsOf('enum_option', row?.optionIds ?? []);
        if (!options) return { skip: `An option of ${name} is not in Asana.` };
        if (asanaType === 'enum')
          return { gid, value: options[0] ?? null, write: options[0] ?? null };
        return { gid, value: options.join(',') || null, write: options };
      }
      case 'people': {
        const people = await gidsOf('user', row?.userIds ?? []);
        if (!people) return { skip: `Someone in ${name} is not in Asana.` };
        return { gid, value: people.join(',') || null, write: people };
      }
      default:
        // A formula, an ID or a reference: Asana works it out, nobody sets it.
        return { skip: `Asana works out ${name} itself, so it is not sent.` };
    }
  }

  /**
   * The task's tags in Asana made CoreTask's, one at a time. A tag added in
   * Asana since the last sync stays, and one taken off there is not put back:
   * Asana wins. A tag made in CoreTask is found in Asana by name, or made.
   */
  private async syncTags(
    task: TaskRow,
    gid: string,
    fresh: AsanaTask,
    kept: Partial<AsanaTask> | null,
  ): Promise<{ conflict?: { coretask: unknown; asana: unknown }; copy: AsanaTask }> {
    const rows = await this.prisma.taskTag.findMany({
      where: { taskId: task.id },
      select: { tag: { select: { id: true, name: true } } },
    });
    const mine = new Map<string, string>();
    for (const { tag } of rows) {
      mine.set(
        (await this.gidOf(task.workspaceId, 'tag', tag.id)) ?? (await this.asanaTag(task, tag)),
        tag.name,
      );
    }
    const theirs = new Set((fresh.tags ?? []).map((tag) => tag.gid));
    const known = new Set((kept?.tags ?? []).map((tag) => tag.gid));

    const takenOffThere: string[] = [];
    const tags = new Map((fresh.tags ?? []).map((tag) => [tag.gid, tag]));
    for (const [tagGid, name] of mine) {
      if (theirs.has(tagGid)) continue;
      if (known.has(tagGid)) {
        takenOffThere.push(name);
        continue;
      }
      await this.writer.addTag(gid, tagGid);
      tags.set(tagGid, { gid: tagGid, name });
    }
    // Only a tag the last sync saw, so one Asana added since is left alone.
    for (const tagGid of theirs) {
      if (mine.has(tagGid) || !known.has(tagGid)) continue;
      await this.writer.removeTag(gid, tagGid);
      tags.delete(tagGid);
    }

    const copy = { ...fresh, tags: [...tags.values()] };
    await this.refUpsert(task.workspaceId, 'task', gid, task.id, copy);
    return {
      copy,
      ...(takenOffThere.length
        ? { conflict: { coretask: takenOffThere, asana: 'taken off in Asana' } }
        : {}),
    };
  }

  /** The Asana tag a CoreTask tag is, by name; made in Asana when it has none. */
  private async asanaTag(task: TaskRow, tag: { id: string; name: string }): Promise<string> {
    const workspaceGid = this.config.asana.workspaceGid!;
    const found = await this.reader.get<{ gid: string; name?: string }[]>(
      `/workspaces/${workspaceGid}/typeahead`,
      { resource_type: 'tag', query: tag.name, count: 20, opt_fields: 'name' },
    );
    const key = tag.name.trim().toLowerCase();
    const made =
      found.find((one) => one.name?.trim().toLowerCase() === key) ??
      (await this.writer.createTag(workspaceGid, tag.name));
    await this.refUpsert(task.workspaceId, 'tag', made.gid, tag.id, {
      gid: made.gid,
      name: made.name ?? tag.name,
    });
    return made.gid;
  }

  /** A file attached in CoreTask, uploaded to the task in Asana. */
  private async attach(task: TaskRow, gid: string, change: AsanaWriteBackChange): Promise<Outcome> {
    const file = change.attachmentId
      ? await this.prisma.attachment.findUnique({
          where: { id: change.attachmentId },
          select: {
            id: true,
            filename: true,
            mimeType: true,
            sizeBytes: true,
            objectKey: true,
            status: true,
          },
        })
      : null;
    if (!file || file.status !== AttachmentStatus.READY) {
      return {
        status: AsanaWriteBackStatus.SKIPPED,
        reason: 'The file is gone, or never finished uploading.',
      };
    }
    const sent = await this.gidOf(task.workspaceId, 'attachment', file.id);
    if (sent) return { status: AsanaWriteBackStatus.SENT, asanaGid: sent };
    if (file.sizeBytes > ASANA_MAX_FILE_BYTES) {
      return { status: AsanaWriteBackStatus.SKIPPED, reason: 'Asana takes files of up to 100 MB.' };
    }

    const bytes = await this.storage.getObject(file.objectKey);
    const made = await this.writer.uploadAttachment(gid, {
      name: file.filename,
      mimeType: file.mimeType,
      bytes,
    });
    // Asana's copy is this file: the import does not bring it back as another.
    await this.refUpsert(task.workspaceId, 'attachment', made.gid, file.id, {
      ...made,
      origin: 'coretask',
    });
    return { status: AsanaWriteBackStatus.SENT, asanaGid: made.gid };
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

  /**
   * The rows either side of the task in its section, as the project shows
   * them: its top-level tasks and the tasks linked in, subtasks that are its
   * rows among them.
   */
  private async neighbour(
    task: TaskRow,
    projectId: string,
    sectionId: string,
  ): Promise<AsanaSectionPlace> {
    const position = (await this.placeIn(task, projectId))?.position ?? null;
    if (position === null) return {};

    const siblings = async (direction: 'lt' | 'gt') => {
      const near = { [direction]: position };
      const [homed, linked] = await Promise.all([
        this.prisma.task.findMany({
          where: {
            projectId,
            sectionId,
            parentTaskId: null,
            archivedAt: null,
            id: { not: task.id },
            position: near,
          },
          orderBy: { position: direction === 'lt' ? 'desc' : 'asc' },
          take: 5,
          select: { id: true, position: true },
        }),
        this.prisma.taskProject.findMany({
          where: {
            projectId,
            sectionId,
            taskId: { not: task.id },
            task: { archivedAt: null },
            position: near,
          },
          orderBy: { position: direction === 'lt' ? 'desc' : 'asc' },
          take: 5,
          select: { taskId: true, position: true },
        }),
      ]);
      return [...homed, ...linked.map((row) => ({ id: row.taskId, position: row.position }))]
        .sort((a, b) => (direction === 'lt' ? b.position - a.position : a.position - b.position))
        .slice(0, 5);
    };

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
    return (await this.placeIn(task, projectId))?.sectionId ?? null;
  }

  /**
   * Where the task sits as a row of the project: its link there, or its home
   * when that is a top-level task's. A subtask's own section and position are
   * its place under its parent, so in its parent's project too it is its
   * link that a drag moved, and that is sent.
   */
  private async placeIn(
    task: TaskRow,
    projectId: string,
  ): Promise<{ sectionId: string | null; position: number } | null> {
    const link = await this.prisma.taskProject.findUnique({
      where: { taskId_projectId: { taskId: task.id, projectId } },
      select: { sectionId: true, position: true },
    });
    if (link) return link;
    if (projectId === task.projectId && !task.parentTaskId) {
      return { sectionId: task.sectionId, position: task.position };
    }
    return null;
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
    change.kind === AsanaWriteBackKind.UPDATE_TASK ||
    change.kind === AsanaWriteBackKind.MOVE_TASK ||
    change.kind === AsanaWriteBackKind.ARCHIVE_TASK
  );
}

const FIELD_NAMES: Record<string, string> = {
  name: 'name',
  notes: 'description',
  completed: 'completion',
  assignee: 'assignee',
  due: 'due date',
  start: 'start date',
  tags: 'tags',
};

function fieldName(field: string): string {
  return customFieldId(field) ? 'a custom field' : (FIELD_NAMES[field] ?? field);
}

/** Whether a change is only to fields a new task is made with. */
function onlyTaskFields(change: Pick<AsanaWriteBackChange, 'fields'>): boolean {
  return change.fields.every((field) => field !== TAGS && !customFieldId(field));
}

/** A custom field's value on a task in Asana, put the way `mineField` puts CoreTask's. */
function fieldValueOf(task: Partial<AsanaTask>, gid: string): string | number | null {
  const value = task.custom_fields?.find((field) => field.gid === gid);
  if (!value) return null;
  switch (value.resource_subtype) {
    case 'text':
      return value.text_value?.trim() || null;
    case 'number':
      return typeof value.number_value === 'number' ? value.number_value : null;
    case 'date':
      return (value.date_value?.date ?? value.date_value?.date_time)?.slice(0, 10) ?? null;
    case 'enum':
      return value.enum_value?.gid ?? null;
    case 'multi_enum':
      return (
        (value.multi_enum_values ?? [])
          .map((option) => option.gid)
          .sort()
          .join(',') || null
      );
    case 'people':
      return (
        (value.people_value ?? [])
          .map((person) => person.gid)
          .sort()
          .join(',') || null
      );
    default:
      return null;
  }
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
