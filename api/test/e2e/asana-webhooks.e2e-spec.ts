import { createHmac } from 'node:crypto';

import { API_PREFIX } from '@coretask/contracts';
import request from 'supertest';

import { ImportQueue } from '../../src/jobs/import/import.queue';

import {
  closeTestContext,
  createTestContext,
  uniqueEmail,
  VALID_PASSWORD,
  type TestContext,
} from './test-app';

/**
 * The address Asana's webhooks call, over real HTTP: the handshake header has
 * to come back, and the signature is over the bytes as they arrived, which
 * only the running app (with its raw body kept) can show.
 */
describe('Asana webhooks (e2e)', () => {
  let context: TestContext;
  let wake: jest.SpyInstance;

  const SECRET = 'b537207f20cbfa02357cf448134da559e8bd39d61597dcd5631b8012eae53e81';
  const sign = (body: string) => createHmac('sha256', SECRET).update(body).digest('hex');

  beforeAll(async () => {
    context = await createTestContext();
  });

  beforeEach(async () => {
    await context.prisma.truncateAllTables();
    // On the class: each module that lists the queue has its own instance.
    wake = jest.spyOn(ImportQueue.prototype, 'wakeLiveSync').mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await closeTestContext(context);
  });

  const server = () => context.app.getHttpServer();
  const url = (id: string) => `${API_PREFIX}/integrations/asana/webhooks/${id}`;

  /** A webhook row as the worker leaves it just before asking Asana to make the webhook. */
  const webhook = async () => {
    const owner = await request(server())
      .post(`${API_PREFIX}/auth/register`)
      .send({ name: 'Olive Owner', email: uniqueEmail('owner'), password: VALID_PASSWORD })
      .expect(201);
    const workspace = await request(server())
      .post(`${API_PREFIX}/workspaces`)
      .set('Authorization', `Bearer ${owner.body.data.accessToken as string}`)
      .send({ name: 'Imported' })
      .expect(201);
    return context.prisma.asanaWebhook.create({
      data: { workspaceId: workspace.body.data.id as string, projectGid: '1214025262267640' },
    });
  };

  it('completes the handshake, then takes signed deliveries and refuses the rest', async () => {
    const row = await webhook();

    // No session, no API key: Asana has neither.
    const handshake = await request(server())
      .post(url(row.id))
      .set('X-Hook-Secret', SECRET)
      .expect(200);
    expect(handshake.headers['x-hook-secret']).toBe(SECRET);
    await context.prisma.asanaWebhook.update({
      where: { id: row.id },
      data: { webhookGid: '1221428008137000' },
    });

    const body = JSON.stringify({
      events: [{ action: 'changed', resource: { gid: '1', resource_type: 'task' } }],
    });
    await request(server())
      .post(url(row.id))
      .set('Content-Type', 'application/json')
      .set('X-Hook-Signature', sign(body))
      .send(body)
      .expect(200);
    expect(wake).toHaveBeenCalledWith(row.workspaceId, row.projectGid);
    const after = await context.prisma.asanaWebhook.findUniqueOrThrow({ where: { id: row.id } });
    expect(after.lastEventAt).not.toBeNull();
    expect(after.secret).not.toContain(SECRET);

    wake.mockClear();
    await request(server())
      .post(url(row.id))
      .set('Content-Type', 'application/json')
      .set('X-Hook-Signature', sign(`${body} `))
      .send(body)
      .expect(401);
    await request(server())
      .post(url(row.id))
      .set('Content-Type', 'application/json')
      .send(body)
      .expect(401);
    // The secret is settled: nobody gets to hand it a new one.
    await request(server()).post(url(row.id)).set('X-Hook-Secret', 'another').expect(401);
    expect(wake).not.toHaveBeenCalled();
  });

  it('answers 410 for a webhook that is no longer in use', async () => {
    await request(server())
      .post(url('01a2664e-e8b1-7412-a8b6-33d62bc94234'))
      .set('X-Hook-Secret', SECRET)
      .expect(410);
  });
});
