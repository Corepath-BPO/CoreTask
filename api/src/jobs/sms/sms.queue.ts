import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { Queue } from 'bullmq';

import { QueueName, SmsJob, type RuleSmsRequest } from '../queue-names';

/** Producer side of text messages. Never throws, as the other queues do not. */
@Injectable()
export class SmsQueue {
  private readonly logger = new Logger(SmsQueue.name);

  constructor(@InjectQueue(QueueName.SMS) private readonly queue: Queue) {}

  /** A "Send a text message" step's request; its key keeps a re-run from sending it twice. */
  async enqueueRuleSms(request: RuleSmsRequest): Promise<void> {
    try {
      await this.queue.add(SmsJob.RULE_SEND, request, {
        jobId: `rule-sms-${request.key}`,
        attempts: 5,
        backoff: { type: 'exponential', delay: 5_000 },
        removeOnComplete: { age: 86_400, count: 5_000 },
        // Kept a week: it holds the reason somebody was not reached.
        removeOnFail: { age: 604_800 },
      });
    } catch (error) {
      this.logger.error(
        { err: error, ruleId: request.ruleId, taskId: request.taskId },
        'Could not enqueue a text message',
      );
    }
  }
}
