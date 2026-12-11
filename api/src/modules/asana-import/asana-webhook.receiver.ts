import { createHmac, timingSafeEqual } from 'node:crypto';

import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';

import { AppException } from '../../common/exceptions/app.exception';
import { AppConfigService } from '../../config/app-config.service';
import { PrismaService } from '../../database/prisma.service';
import { ImportQueue } from '../../jobs/import/import.queue';
import { decryptSecret, deriveKey, encryptSecret } from '../webhooks/lib/secret-cipher';

/** What a delivery carries that decides how it is answered. */
export interface AsanaDelivery {
  /** `X-Hook-Secret`: Asana's handshake, sent once when the webhook is made. */
  hookSecret?: string;
  /** `X-Hook-Signature`: HMAC-SHA256 of the body under that secret, in hex. */
  signature?: string;
  /** The body exactly as it arrived; the signature is over these bytes. */
  rawBody?: Buffer;
}

/** Whether `signature` is the body's HMAC-SHA256 under `secret`. */
export function signedByAsana(secret: string, rawBody: Buffer, signature: string): boolean {
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  const given = Buffer.from(signature, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * The receiving end of Asana's webhooks.
 *
 * A delivery is a nudge, not data: it says a project changed, and live sync
 * then reads that project's event stream, which is where it has always got
 * what changed. So nothing in the body is trusted beyond "there were events",
 * and a delivery that is lost costs only the wait for the next tick.
 *
 * The route has no session. What lets a request in is the webhook's id in
 * the address, which only Asana was given, and then the signature.
 */
@Injectable()
export class AsanaWebhookReceiver {
  private readonly logger = new Logger(AsanaWebhookReceiver.name);
  private readonly key: Buffer;

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: ImportQueue,
    config: AppConfigService,
  ) {
    this.key = deriveKey(config.webhooks.encryptionKeyMaterial);
  }

  /** Returns the secret to echo when the delivery was Asana's handshake. */
  async receive(id: string, delivery: AsanaDelivery): Promise<{ handshake: string | null }> {
    const webhook = await this.prisma.asanaWebhook.findUnique({ where: { id } });
    // 410 is how Asana is told to stop: it deletes a webhook that answers so.
    if (!webhook) throw new HttpException('This webhook is no longer in use.', HttpStatus.GONE);

    if (delivery.hookSecret) {
      // Once only, while the webhook is being made. After that the secret is
      // settled, and a second handshake would be someone replacing it.
      if (webhook.webhookGid || webhook.secret) {
        throw AppException.unauthorized('UNAUTHORIZED', 'This webhook is already set up.');
      }
      await this.prisma.asanaWebhook.update({
        where: { id },
        data: { secret: encryptSecret(delivery.hookSecret, this.key) },
      });
      return { handshake: delivery.hookSecret };
    }

    if (
      !webhook.secret ||
      !delivery.signature ||
      !delivery.rawBody ||
      !signedByAsana(decryptSecret(webhook.secret, this.key), delivery.rawBody, delivery.signature)
    ) {
      throw AppException.unauthorized('UNAUTHORIZED', 'This request was not signed by Asana.');
    }

    // Asana also sends an empty delivery every few hours, to see the target is there.
    if (!hasEvents(delivery.rawBody)) return { handshake: null };

    await this.prisma.asanaWebhook.update({ where: { id }, data: { lastEventAt: new Date() } });
    try {
      await this.queue.wakeLiveSync(webhook.workspaceId, webhook.projectGid);
    } catch (error) {
      // Still a 200: the tick will read it, and an error would have Asana
      // retry and, in time, switch the webhook off.
      this.logger.warn({ err: error, webhookId: id }, 'Could not queue a live sync for a webhook');
    }
    return { handshake: null };
  }
}

function hasEvents(rawBody: Buffer): boolean {
  try {
    const body = JSON.parse(rawBody.toString('utf8')) as { events?: unknown };
    return Array.isArray(body.events) && body.events.length > 0;
  } catch {
    return false;
  }
}
