import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { UnrecoverableError, type Job } from 'bullmq';

import { SmsService } from '../../integrations/sms/sms.service';
import { SmsNotSentError } from '../../integrations/sms/twilio.client';
import { AutomationSendFailures } from '../../modules/automations/automation-send-failures.service';
import { isLastAttempt } from '../last-attempt';
import { QueueName, type RuleSmsRequest } from '../queue-names';

/** Consumer for text messages. Registered only in `WorkerModule`. */
@Processor(QueueName.SMS, { concurrency: 2 })
export class SmsProcessor extends WorkerHost {
  private readonly logger = new Logger(SmsProcessor.name);

  constructor(
    private readonly sms: SmsService,
    private readonly failures: AutomationSendFailures,
  ) {
    super();
  }

  async process(job: Job<RuleSmsRequest>): Promise<void> {
    const { to, body, ruleId, taskId, runLogId } = job.data;
    try {
      await this.sms.send({ to, body });
    } catch (error) {
      const refused = error instanceof SmsNotSentError;
      if (!refused && !isLastAttempt(job)) throw error;

      const reason = error instanceof Error ? error.message : String(error);
      this.logger.error({ err: error, ruleId, taskId }, 'A rule’s text message was not sent');
      await this.failures.record(runLogId, to, reason);
      throw refused ? new UnrecoverableError(reason) : error;
    }
  }
}
