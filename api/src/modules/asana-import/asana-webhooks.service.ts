import { Injectable, Logger } from '@nestjs/common';

import { AppConfigService } from '../../config/app-config.service';
import { PrismaService } from '../../database/prisma.service';
import {
  AsanaWebhookClient,
  type AsanaWebhookRecord,
} from '../../integrations/asana/asana-webhook.client';

import { pool, readableError } from './asana-import-run';

/**
 * Keeps one Asana webhook on every project live sync follows.
 *
 * Asked every few minutes from the live sync tick, it compares what Asana
 * says it has with what is recorded here and closes the gap: a project
 * without a working webhook gets one, a webhook for a project no longer
 * followed is removed, and so is one of ours that Asana has but no row
 * accounts for.
 *
 * Asana switches a webhook off when its target fails for long enough (a
 * deploy that ran long, an outage), so "has a row" is never taken as "is
 * working": Asana's own list decides.
 *
 * Nothing here can fail a tick. Without a webhook a project is simply read on
 * the interval, as every project was before there were any.
 */
@Injectable()
export class AsanaWebhooksService {
  private readonly logger = new Logger(AsanaWebhooksService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly client: AsanaWebhookClient,
  ) {}

  get enabled(): boolean {
    return this.config.asana.webhookTargetBase !== null;
  }

  /** Returns how many webhooks were made, for the log. */
  async ensure(
    workspaceId: string,
    asanaWorkspaceGid: string,
    projectGids: readonly string[],
  ): Promise<number> {
    const base = this.config.asana.webhookTargetBase;
    if (!base) return 0;

    try {
      const remote = new Map<string, AsanaWebhookRecord>();
      for (const webhook of await this.client.list(asanaWorkspaceGid)) {
        if (webhook.target?.startsWith(`${base}/`)) remote.set(webhook.gid, webhook);
      }

      const rows = await this.prisma.asanaWebhook.findMany({ where: { workspaceId } });
      const followed = new Set(projectGids);
      const kept = new Set<string>();
      const missing: string[] = [];

      const byProject = new Map(rows.map((row) => [row.projectGid, row]));
      for (const projectGid of followed) {
        const row = byProject.get(projectGid);
        const theirs = row?.webhookGid ? remote.get(row.webhookGid) : undefined;
        if (row?.webhookGid && row.secret && theirs && theirs.active !== false) {
          kept.add(row.webhookGid);
        } else {
          missing.push(projectGid);
        }
      }

      // No longer followed: live sync dropped the project, or it left Asana.
      for (const row of rows) {
        if (followed.has(row.projectGid)) continue;
        await this.prisma.asanaWebhook.delete({ where: { id: row.id } });
      }

      let made = 0;
      await pool(missing, 3, async (projectGid) => {
        try {
          // A fresh row each time: its id is the address, and a webhook that
          // half-existed must not be able to finish its handshake late.
          await this.prisma.asanaWebhook.deleteMany({ where: { workspaceId, projectGid } });
          const row = await this.prisma.asanaWebhook.create({ data: { workspaceId, projectGid } });
          const created = await this.client.create(projectGid, `${base}/${row.id}`);
          await this.prisma.asanaWebhook.update({
            where: { id: row.id },
            data: { webhookGid: created.gid },
          });
          kept.add(created.gid);
          made += 1;
        } catch (error) {
          await this.prisma.asanaWebhook.deleteMany({ where: { workspaceId, projectGid } });
          this.logger.warn(
            { workspaceId, projectGid, reason: readableError(error) },
            'Could not make an Asana webhook; the project is read on the interval',
          );
        }
      });

      // Ours by their address, but nothing here answers for them any more.
      for (const gid of remote.keys()) {
        if (!kept.has(gid)) await this.client.remove(gid).catch(() => undefined);
      }

      if (made > 0) this.logger.log({ workspaceId, made }, 'Asana webhooks made');
      return made;
    } catch (error) {
      this.logger.warn(
        { workspaceId, reason: readableError(error) },
        'Could not check the Asana webhooks',
      );
      return 0;
    }
  }

  /** Live sync was switched off: every webhook of the workspace goes. */
  async removeAll(workspaceId: string): Promise<void> {
    const rows = await this.prisma.asanaWebhook.findMany({ where: { workspaceId } });
    // The rows first: from then on a delivery is answered 410, which ends the
    // webhook in Asana even if the call below never gets through.
    await this.prisma.asanaWebhook.deleteMany({ where: { workspaceId } });
    await pool(rows, 3, async (row) => {
      if (row.webhookGid) await this.client.remove(row.webhookGid).catch(() => undefined);
    });
  }
}
