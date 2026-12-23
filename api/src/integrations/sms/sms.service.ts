import { Injectable, Logger } from '@nestjs/common';

import { AppConfigService } from '../../config/app-config.service';

import { maskedNumber, TwilioClient, type SmsMessage } from './twilio.client';

/** 555-0100 to 555-0199, in any area code: kept for fiction, and nobody's phone. */
const FICTIONAL_NUMBER = /^\+1\d{3}55501\d{2}$/;

@Injectable()
export class SmsService {
  private readonly logger = new Logger(SmsService.name);

  constructor(
    private readonly config: AppConfigService,
    private readonly twilio: TwilioClient,
  ) {}

  /** Sends a text, except from a test run or to a number that cannot be anybody's. */
  async send(message: SmsMessage): Promise<void> {
    if (this.config.nodeEnv === 'test') {
      this.logger.debug({ to: maskedNumber(message.to) }, 'Text suppressed (test environment)');
      return;
    }
    if (FICTIONAL_NUMBER.test(message.to)) {
      this.logger.warn({ to: maskedNumber(message.to) }, 'Text suppressed (fictional number)');
      return;
    }

    await this.twilio.send(message);
  }
}
