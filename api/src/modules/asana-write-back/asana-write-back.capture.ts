import { AutomationTrigger } from '@coretask/contracts';
import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { AsanaWriteBackKind, ImportSource, type Prisma } from '@prisma/client';
import { Queue } from 'bullmq';

import { PrismaService } from '../../database/prisma.service';
import { AsanaWriteBackJob, QueueName, type AsanaWriteBackJobData } from '../../jobs/queue-names';
import type { AutomationEvent } from '../automations/automation-event.publisher';

import { AsanaWriteBackLedger } from './asana-write-back.ledger';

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
    if (!change) return true;

    try {
      const { count } = await this.prisma.asanaWriteBackChange.createMany({
        data: [change],
        skipDuplicates: true,
      });
      if (count > 0) {
        this.ledger.forget(event.workspaceId);
        const data: AsanaWriteBackJobData = { taskId: change.taskId };
        await this.queue.add(AsanaWriteBackJob.SEND, data, {
          jobId: `send-${change.taskId}-${event.eventId}`,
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
        { err: error, eventId: event.eventId, taskId: change.taskId },
        'Could not record a change for Asana',
      );
    }
    return true;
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
