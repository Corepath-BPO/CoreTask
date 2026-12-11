import { createHmac } from 'node:crypto';

import { HttpException } from '@nestjs/common';

import type { AppConfigService } from '../../config/app-config.service';
import type { PrismaService } from '../../database/prisma.service';
import type { ImportQueue } from '../../jobs/import/import.queue';
import { deriveKey, encryptSecret } from '../webhooks/lib/secret-cipher';

import { AsanaWebhookReceiver, signedByAsana } from './asana-webhook.receiver';

const MATERIAL = 'a-test-key-that-is-long-enough-to-derive-from';
const SECRET = 'b537207f20cbfa02357cf448134da559e8bd39d61597dcd5631b8012eae53e81';
const ID = '01a2664e-e8b1-7412-a8b6-33d62bc94234';

const sign = (body: string, secret = SECRET) =>
  createHmac('sha256', secret).update(body).digest('hex');

function setup(row: object | null) {
  const prisma = {
    asanaWebhook: {
      findUnique: jest.fn().mockResolvedValue(row),
      update: jest.fn().mockResolvedValue({}),
    },
  };
  const queue = { wakeLiveSync: jest.fn().mockResolvedValue(undefined) };
  const receiver = new AsanaWebhookReceiver(
    prisma as unknown as PrismaService,
    queue as unknown as ImportQueue,
    { webhooks: { encryptionKeyMaterial: MATERIAL } } as unknown as AppConfigService,
  );
  return { receiver, prisma, queue };
}

const settled = () => ({
  id: ID,
  workspaceId: 'w1',
  projectGid: 'p1',
  webhookGid: 'wh1',
  secret: encryptSecret(SECRET, deriveKey(MATERIAL)),
});

describe('signedByAsana', () => {
  it('accepts the body it was signed over, and nothing else', () => {
    const body = Buffer.from('{"events":[]}');
    expect(signedByAsana(SECRET, body, sign('{"events":[]}'))).toBe(true);
    expect(signedByAsana(SECRET, Buffer.from('{"events":[1]}'), sign('{"events":[]}'))).toBe(false);
    expect(signedByAsana(SECRET, body, 'not-hex')).toBe(false);
    expect(signedByAsana(SECRET, body, '')).toBe(false);
  });
});

describe('AsanaWebhookReceiver', () => {
  it('answers 410 for a webhook it does not know, so Asana drops it', async () => {
    const { receiver } = setup(null);
    await expect(receiver.receive(ID, {})).rejects.toMatchObject({ status: 410 });
    await expect(receiver.receive(ID, {})).rejects.toBeInstanceOf(HttpException);
  });

  it('keeps the handshake secret, encrypted, and echoes it', async () => {
    const { receiver, prisma, queue } = setup({ id: ID, webhookGid: null, secret: null });
    const answer = await receiver.receive(ID, { hookSecret: SECRET });

    expect(answer.handshake).toBe(SECRET);
    const stored = prisma.asanaWebhook.update.mock.calls[0][0].data.secret as string;
    expect(stored).not.toContain(SECRET);
    expect(queue.wakeLiveSync).not.toHaveBeenCalled();
  });

  it('refuses a second handshake once the webhook is set up', async () => {
    const { receiver, prisma } = setup(settled());
    await expect(receiver.receive(ID, { hookSecret: 'someone-elses' })).rejects.toMatchObject({
      status: 401,
    });
    expect(prisma.asanaWebhook.update).not.toHaveBeenCalled();
  });

  it('queues a sync of the project for a signed delivery with events', async () => {
    const { receiver, queue } = setup(settled());
    const body = '{"events":[{"action":"changed","resource":{"gid":"1","resource_type":"task"}}]}';
    await receiver.receive(ID, { signature: sign(body), rawBody: Buffer.from(body) });
    expect(queue.wakeLiveSync).toHaveBeenCalledWith('w1', 'p1');
  });

  it('accepts a signed heartbeat without queueing anything', async () => {
    const { receiver, queue } = setup(settled());
    const body = '{"events":[]}';
    await receiver.receive(ID, { signature: sign(body), rawBody: Buffer.from(body) });
    expect(queue.wakeLiveSync).not.toHaveBeenCalled();
  });

  it('refuses an unsigned or wrongly signed delivery', async () => {
    const { receiver, queue } = setup(settled());
    const body = '{"events":[{"action":"changed"}]}';
    await expect(receiver.receive(ID, { rawBody: Buffer.from(body) })).rejects.toMatchObject({
      status: 401,
    });
    await expect(
      receiver.receive(ID, { signature: sign(body, 'wrong'), rawBody: Buffer.from(body) }),
    ).rejects.toMatchObject({ status: 401 });
    expect(queue.wakeLiveSync).not.toHaveBeenCalled();
  });

  it('still answers when the queue is down: the tick will read it', async () => {
    const { receiver, queue } = setup(settled());
    queue.wakeLiveSync.mockRejectedValue(new Error('redis is away'));
    const body = '{"events":[{"action":"changed"}]}';
    await expect(
      receiver.receive(ID, { signature: sign(body), rawBody: Buffer.from(body) }),
    ).resolves.toEqual({ handshake: null });
  });
});
