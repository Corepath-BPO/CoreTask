import { Injectable, Logger } from '@nestjs/common';

import { apiErrorText, fetchWithTimeout, safeBody } from '../../common/utils/http.util';
import { AppConfigService } from '../../config/app-config.service';

export interface SmsMessage {
  /** The number as carriers take it: "+17135550100". */
  to: string;
  body: string;
}

/**
 * A text that will not go however often it is tried: a landline, somebody who
 * replied STOP — or one that may have gone already, where trying again would
 * send it twice.
 */
export class SmsNotSentError extends Error {}

/** Connection failures where nothing can have reached Twilio. */
const NEVER_CONNECTED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']);

/**
 * Twilio's Messages API.
 *
 * Against `fetch` rather than the SDK for the reason the Graph transport gives:
 * one call, and a request of a few lines.
 */
@Injectable()
export class TwilioClient {
  private readonly logger = new Logger(TwilioClient.name);

  constructor(private readonly config: AppConfigService) {}

  /**
   * Throws a plain error only when Twilio certainly did not take the message —
   * it was rate-limited, or never reached — since that is what gets retried.
   * Twilio offers no way to say "the same message again", so a request that
   * timed out is not repeated: a text not sent can be sent by hand, and one
   * sent twice cannot be taken back.
   */
  async send(message: SmsMessage): Promise<void> {
    const { accountSid, authToken, baseUrl, fromNumber, messagingServiceSid, timeoutMs } =
      this.config.sms;
    if (!accountSid || !authToken) throw new SmsNotSentError('Text messages are not set up.');

    let response: Response;
    try {
      response = await fetchWithTimeout(
        `${baseUrl}/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`,
        {
          method: 'POST',
          headers: {
            Authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({
            To: message.to,
            Body: message.body,
            // Curly quotes and long dashes become plain ones: a single one of
            // them more than doubles how many texts the message is billed as.
            SmartEncoded: 'true',
            ...(messagingServiceSid
              ? { MessagingServiceSid: messagingServiceSid }
              : { From: fromNumber ?? '' }),
          }).toString(),
        },
        timeoutMs,
        'Twilio',
      );
    } catch (error) {
      const cause = error instanceof Error ? (error.cause as { code?: string } | undefined) : null;
      if (cause?.code && NEVER_CONNECTED.has(cause.code)) {
        throw new Error('Twilio could not be reached', { cause: error });
      }
      throw new SmsNotSentError(
        `Twilio may not have taken the text, and it was not tried again: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (response.ok) {
      this.logger.log({ to: maskedNumber(message.to) }, 'Text message sent via Twilio');
      return;
    }

    const refusal = `Twilio refused the text (${response.status}): ${apiErrorText(await safeBody(response))}`;
    if (response.status === 429 || response.status === 503) throw new Error(refusal);
    throw new SmsNotSentError(refusal);
  }
}

/** Enough of a number to recognise it in a log, and no more. */
export function maskedNumber(number: string): string {
  return `…${number.slice(-4)}`;
}
