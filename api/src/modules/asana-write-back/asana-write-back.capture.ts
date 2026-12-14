import { randomUUID } from 'node:crypto';

import { AutomationTrigger } from '@coretask/contracts';
import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { AsanaWriteBackKind, ImportSource, type Prisma } from '@prisma/client';
import { Queue } from 'bullmq';

import { PrismaService } from '../../database/prisma.service';
import { AsanaWriteBackJob, QueueName, type AsanaWriteBackJobData } from '../../jobs/queue-names';
import type { AutomationEvent } from '../automations/automation-event.publisher';

import { AsanaWriteBackLedger, customField, TAGS } from './asana-write-back.ledger';

/** A moment for more of the same edit to arrive, so typing is one write. */
const SEND_DELAY_MS = 2_000;

/** The list view's field names, as the Asana fields they are sent as. */
const ASANA_FIELD: Record<string, string> = {
  title: 'name',
  description: 'notes',
  status: 'completed',
  assignees: 'assignee',
  dueDate: 'due',
  startDate: 'start',
};

/**
 * Picks out the changes to send to Asana from CoreTask's own events — the
 * ones its rules run on — in the projects that send.
 *
 * Only a person's change is sent. The import and live sync write to the
 * database without raising events, so nothing that came from Asana goes
 * back; and in a project that sends, CoreTask's rules stand down, so there is
 * no rule's change to send either. What Asana's rules do with the change
 * comes back by live sync.
 */
@Injectable()
export class AsanaWriteBackCapture {
  private readonly logger = new Logger(AsanaWriteBackCapture.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: AsanaWriteBackLedger,
    @InjectQueue(QueueName.ASANA_WRITE_BACK) private readonly queue: Queue,
  ) {}

  /**
   * Records what the event changed, when its project sends. True when the
   * project sends, whatever the event: the caller keeps CoreTask's rules off it.
   */
  async capture(event: AutomationEvent): Promise<boolean> {
    if (event.entityType === 'TICKET') return false;
    if (!(await this.ledger.covers(event.workspaceId, event.projectId))) return false;

    // A rule's hop from before sending was switched on, the clock, a resumed
    // run: nobody's change, and nothing to send.
    if (event.depth > 0 || event.causedByRuleId || !event.actorId || event.resumeFromNodeId) {
      return true;
    }

    const change = await this.changeFor(event);
    if (change) await this.record(change);
    return true;
  }

  /**
   * A person changed a task's tags. No rule watches tags, so they raise no
   * event to read this from: the tags service says so here instead.
   */
  async tagsChanged(workspaceId: string, taskId: string, actorId: string): Promise<void> {
    const task = await this.prisma.task.findUnique({
      where: { id: taskId },
      select: { projectId: true },
    });
    if (!task?.projectId || !(await this.ledger.covers(workspaceId, task.projectId))) return;
    await this.record({
      workspaceId,
      projectId: task.projectId,
      taskId,
      actorId,
      eventId: randomUUID(),
      kind: AsanaWriteBackKind.UPDATE_TASK,
      fields: [TAGS],
    });
  }

  /**
   * A person archived a task. No rule watches that either, so the services
   * that archive say so here. Asana has no archive: the task is deleted
   * there, into its trash. One that never reached Asana has nothing to delete.
   */
  async taskArchived(workspaceId: string, taskId: string, actorId: string): Promise<void> {
    const task = await this.prisma.task.findUnique({
      where: { id: taskId },
      select: { projectId: true },
    });
    if (!task?.projectId || !(await this.ledger.covers(workspaceId, task.projectId))) return;
    await this.record({
      workspaceId,
      projectId: task.projectId,
      taskId,
      actorId,
      eventId: randomUUID(),
      kind: AsanaWriteBackKind.ARCHIVE_TASK,
    });
  }

  /** The change kept, and its send queued a moment from now. */
  private async record(change: Prisma.AsanaWriteBackChangeCreateManyInput): Promise<void> {
    try {
      const { count } = await this.prisma.asanaWriteBackChange.createMany({
        data: [change],
        skipDuplicates: true,
      });
      if (count > 0) {
        this.ledger.forget(change.workspaceId);
        const data: AsanaWriteBackJobData = { taskId: change.taskId };
        await this.queue.add(AsanaWriteBackJob.SEND, data, {
          jobId: `send-${change.taskId}-${change.eventId}`,
          delay: SEND_DELAY_MS,
          attempts: 1,
          removeOnComplete: { age: 3_600, count: 500 },
          removeOnFail: { age: 86_400 },
        });
      }
    } catch (error) {
      // The sweep finds a change whose job was lost; one that was never
      // written is logged, and the person's edit stands in CoreTask.
      this.logger.error(
        { err: error, eventId: change.eventId, taskId: change.taskId },
        'Could not record a change for Asana',
      );
    }
  }

  private async changeFor(
    event: AutomationEvent,
  ): Promise<Prisma.AsanaWriteBackChangeCreateManyInput | null> {
    const base = {
      workspaceId: event.workspaceId,
      projectId: event.projectId,
      actorId: event.actorId ?? null,
      eventId: event.eventId,
    };

    switch (event.trigger) {
      case AutomationTrigger.TASK_CREATED: {
        const task = await this.prisma.task.findUnique({
          where: { id: event.entityId },
          select: { projectId: true },
        });
        // Added to a further project rather than made: Asana's other
        // projects are not sent yet.
        if (!task || task.projectId !== event.projectId) return null;
        if (await this.hasRef(event.workspaceId, event.entityId)) return null;
        return { ...base, taskId: event.entityId, kind: AsanaWriteBackKind.CREATE_TASK };
      }
      case AutomationTrigger.TASK_UPDATED: {
        const fields = [
          ...new Set(
            (event.changedFields ?? []).map((field) => ASANA_FIELD[field]).filter(Boolean),
          ),
        ] as string[];
        if (fields.length === 0) return null;
        return { ...base, taskId: event.entityId, kind: AsanaWriteBackKind.UPDATE_TASK, fields };
      }
      case AutomationTrigger.TASK_MOVED_TO_SECTION:
        return {
          ...base,
          taskId: event.entityId,
          kind: AsanaWriteBackKind.MOVE_TASK,
          fields: ['section'],
        };
      case AutomationTrigger.COMMENT_ADDED: {
        const taskId = event.after?.taskId;
        if (typeof taskId !== 'string') return null;
        return { ...base, taskId, commentId: event.entityId, kind: AsanaWriteBackKind.ADD_COMMENT };
      }
      case AutomationTrigger.CUSTOM_FIELD_CHANGED: {
        const fieldId = event.after?.fieldId;
        if (typeof fieldId !== 'string') return null;
        return {
          ...base,
          taskId: event.entityId,
          kind: AsanaWriteBackKind.UPDATE_TASK,
          fields: [customField(fieldId)],
        };
      }
      case AutomationTrigger.ATTACHMENT_ADDED: {
        const attachmentId = event.after?.attachmentId;
        if (typeof attachmentId !== 'string') return null;
        return {
          ...base,
          taskId: event.entityId,
          attachmentId,
          kind: AsanaWriteBackKind.ADD_ATTACHMENT,
        };
      }
      default:
        return null;
    }
  }

  private async hasRef(workspaceId: string, taskId: string): Promise<boolean> {
    const ref = await this.prisma.externalRef.findFirst({
      where: { workspaceId, source: ImportSource.ASANA, entityType: 'task', entityId: taskId },
      select: { id: true },
    });
    return Boolean(ref);
  }
}
