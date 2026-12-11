import type { AppConfigService } from '../../config/app-config.service';
import type { PrismaService } from '../../database/prisma.service';
import type { AsanaWebhookClient } from '../../integrations/asana/asana-webhook.client';

import { AsanaWebhooksService } from './asana-webhooks.service';

const BASE = 'https://api.example.test/api/v1/integrations/asana/webhooks';

interface Row {
  id: string;
  workspaceId: string;
  projectGid: string;
  webhookGid: string | null;
  secret: string | null;
}

function setup(rows: Row[], remote: object[], base: string | null = BASE) {
  let next = 0;
  const table = [...rows];
  const prisma = {
    asanaWebhook: {
      findMany: jest.fn(async () => [...table]),
      delete: jest.fn(async ({ where }: { where: { id: string } }) => {
        table.splice(
          table.findIndex((row) => row.id === where.id),
          1,
        );
      }),
      deleteMany: jest.fn(async ({ where }: { where: { projectGid?: string } }) => {
        for (let i = table.length - 1; i >= 0; i -= 1) {
          if (!where.projectGid || table[i].projectGid === where.projectGid) table.splice(i, 1);
        }
      }),
      create: jest.fn(async ({ data }: { data: { workspaceId: string; projectGid: string } }) => {
        const row = { id: `new-${(next += 1)}`, webhookGid: null, secret: null, ...data };
        table.push(row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => {
        Object.assign(table.find((row) => row.id === where.id) ?? {}, data);
      }),
    },
  };
  const client = {
    list: jest.fn().mockResolvedValue(remote),
    create: jest.fn(async (projectGid: string) => ({ gid: `made-${projectGid}` })),
    remove: jest.fn().mockResolvedValue(undefined),
  };
  const service = new AsanaWebhooksService(
    prisma as unknown as PrismaService,
    { asana: { webhookTargetBase: base } } as unknown as AppConfigService,
    client as unknown as AsanaWebhookClient,
  );
  return { service, client, table };
}

const row = (projectGid: string, webhookGid: string | null, secret: string | null = 's'): Row => ({
  id: `row-${projectGid}`,
  workspaceId: 'w1',
  projectGid,
  webhookGid,
  secret,
});
const theirs = (gid: string, id: string, active = true) => ({
  gid,
  active,
  target: `${BASE}/${id}`,
});

describe('AsanaWebhooksService.ensure', () => {
  it('does nothing where Asana could not reach this API', async () => {
    const { service, client } = setup([], [], null);
    expect(service.enabled).toBe(false);
    expect(await service.ensure('w1', 'aw', ['p1'])).toBe(0);
    expect(client.list).not.toHaveBeenCalled();
  });

  it('makes a webhook for each followed project that has none', async () => {
    const { service, client, table } = setup([], []);
    expect(await service.ensure('w1', 'aw', ['p1', 'p2'])).toBe(2);
    expect(client.create).toHaveBeenCalledWith('p1', `${BASE}/new-1`);
    expect(table.map((r) => r.webhookGid).sort()).toEqual(['made-p1', 'made-p2']);
  });

  it('leaves a working webhook alone', async () => {
    const { service, client } = setup([row('p1', 'wh1')], [theirs('wh1', 'row-p1')]);
    expect(await service.ensure('w1', 'aw', ['p1'])).toBe(0);
    expect(client.create).not.toHaveBeenCalled();
    expect(client.remove).not.toHaveBeenCalled();
  });

  it('replaces one Asana switched off, and one Asana no longer has', async () => {
    const { service, client, table } = setup(
      [row('p1', 'wh1'), row('p2', 'wh2')],
      [theirs('wh1', 'row-p1', false)],
    );
    expect(await service.ensure('w1', 'aw', ['p1', 'p2'])).toBe(2);
    expect(client.remove).toHaveBeenCalledWith('wh1');
    expect(table.map((r) => r.webhookGid).sort()).toEqual(['made-p1', 'made-p2']);
  });

  it('removes what is no longer followed, and ours that nothing answers for', async () => {
    const { service, client, table } = setup(
      [row('p1', 'wh1'), row('gone', 'wh9')],
      [theirs('wh1', 'row-p1'), theirs('wh9', 'row-gone'), theirs('stray', 'nobody')],
    );
    await service.ensure('w1', 'aw', ['p1']);
    expect(table.map((r) => r.projectGid)).toEqual(['p1']);
    expect(client.remove.mock.calls.map((call) => call[0]).sort()).toEqual(['stray', 'wh9']);
  });

  it("never touches another application's webhooks", async () => {
    const { service, client } = setup(
      [],
      [{ gid: 'other', active: true, target: 'https://hooks.elsewhere.test/x' }],
    );
    await service.ensure('w1', 'aw', []);
    expect(client.remove).not.toHaveBeenCalled();
  });

  it('keeps no row for a webhook Asana refused', async () => {
    const { service, client, table } = setup([], []);
    client.create.mockRejectedValue(new Error('target did not answer'));
    expect(await service.ensure('w1', 'aw', ['p1'])).toBe(0);
    expect(table).toEqual([]);
  });
});
