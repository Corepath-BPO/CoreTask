import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { UnrecoverableError, type Job } from 'bullmq';

import { SmsService } from '../../integrations/sms/sms.service';
import { SmsNotSentError } from '../../integrations/sms/twilio.client';
import { QueueName, type RuleSmsRequest } from '../queue-names';

/** Consumer for text messages. Registered only in `WorkerModule`. */
@Processor(QueueName.SMS, { concurrency: 2 })
export class SmsProcessor extends WorkerHost {
  private readonly logger = new Logger(SmsProcessor.name);

  constructor(private readonly sms: SmsService) {
    super();
  }

  async process(job: Job<RuleSmsRequest>): Promise<void> {
    const { to, body, ruleId, taskId } = job.data;
    try {
      await this.sms.send({ to, body });
    } catch (error) {
      if (!(error instanceof SmsNotSentError)) throw error;
      this.logger.error({ err: error, ruleId, taskId }, 'A rule’s text message was not sent');
      throw new UnrecoverableError(error.message);
    }
  }
}
