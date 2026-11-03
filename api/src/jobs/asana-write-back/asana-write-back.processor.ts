import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';

import { AsanaWriteBackSender } from '../../modules/asana-write-back/asana-write-back.sender';
import { AsanaWriteBackJob, QueueName, type AsanaWriteBackJobData } from '../queue-names';

/** How often retries that have come due are picked up. */
const SWEEP_EVERY_MS = 30_000;

/**
 * Sends CoreTask's changes to Asana. One job at a time, so one task's
 * changes are never sent by two jobs at once, and the writes go out in the
 * order people made them.
 */
@Processor(QueueName.ASANA_WRITE_BACK, { concurrency: 1 })
export class AsanaWriteBackProcessor extends WorkerHost implements OnApplicationBootstrap {
  private readonly logger = new Logger(AsanaWriteBackProcessor.name);

  constructor(
    private readonly sender: AsanaWriteBackSender,
    @InjectQueue(QueueName.ASANA_WRITE_BACK) private readonly queue: Queue,
  ) {
    super();
  }

  async onApplicationBootstrap(): Promise<void> {
    try {
      await this.queue.upsertJobScheduler(
        AsanaWriteBackJob.SWEEP,
        { every: SWEEP_EVERY_MS },
        {
          name: AsanaWriteBackJob.SWEEP,
          opts: { attempts: 1, removeOnComplete: { count: 20 }, removeOnFail: { age: 86_400 } },
        },
      );
    } catch (error) {
      this.logger.error({ err: error }, 'Could not schedule the Asana write-back sweep');
    }
  }

  async process(job: Job<AsanaWriteBackJobData>): Promise<unknown> {
    switch (job.name) {
      case AsanaWriteBackJob.SEND:
        return { settled: await this.sender.send(job.data.taskId) };
      case AsanaWriteBackJob.SWEEP: {
        const taskIds = await this.sender.sweep();
        for (const taskId of taskIds) {
          const data: AsanaWriteBackJobData = { taskId };
          await this.queue.add(AsanaWriteBackJob.SEND, data, {
            // One per task per sweep: a task already waiting is not queued twice.
            jobId: `send-${taskId}-sweep-${Math.floor(Date.now() / SWEEP_EVERY_MS)}`,
            attempts: 1,
            removeOnComplete: { age: 3_600, count: 500 },
            removeOnFail: { age: 86_400 },
          });
        }
        return { queued: taskIds.length };
      }
      default:
        this.logger.warn({ name: job.name }, 'Unknown Asana write-back job');
        return { skipped: true };
    }
  }
}
