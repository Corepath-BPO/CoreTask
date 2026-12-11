import { Injectable } from '@nestjs/common';

import { fetchWithTimeout } from '../../common/utils/http.util';
import { AppConfigService } from '../../config/app-config.service';

import { AsanaApiClient, AsanaApiError } from './asana-api.client';

/** A webhook as Asana lists it. */
export interface AsanaWebhookRecord {
  gid: string;
  active?: boolean;
  target?: string;
  resource?: { gid: string } | null;
}

/**
 * Asana's webhooks: asking Asana to call CoreTask when a project changes, and
 * to stop.
 *
 * Its own client because it is neither of the other two. `AsanaApiClient`
 * only reads, by construction; `AsanaWriteClient` changes tasks, and only the
 * write-back sender has it. This one changes nothing a person would see in
 * Asana: the only things it can make or remove are subscriptions. Requests go
 * through the read client's gate, so they spend the same token's budget.
 */
@Injectable()
export class AsanaWebhookClient {
  constructor(
    private readonly config: AppConfigService,
    private readonly reader: AsanaApiClient,
  ) {}

  /** Every webhook this token has in the workspace. */
  list(workspaceGid: string): Promise<AsanaWebhookRecord[]> {
    return this.reader.list<AsanaWebhookRecord>('/webhooks', {
      workspace: workspaceGid,
      opt_fields: 'active,target,resource.gid',
    });
  }

  /**
   * Subscribes `target` to a project. Asana calls the target before it
   * answers, with the secret it will sign deliveries with, so the target has
   * to be up and ready to keep it.
   */
  async create(projectGid: string, target: string): Promise<AsanaWebhookRecord> {
    const body = await this.send<{ data: AsanaWebhookRecord }>('POST', '/webhooks', {
      data: { resource: projectGid, target },
    });
    return body.data;
  }

  /** Ends a subscription. One Asana no longer has is already ended. */
  async remove(webhookGid: string): Promise<void> {
    try {
      await this.send('DELETE', `/webhooks/${webhookGid}`);
    } catch (error) {
      if (error instanceof AsanaApiError && (error.status === 404 || error.status === 403)) return;
      throw error;
    }
  }

  private async send<T>(method: 'POST' | 'DELETE', path: string, data?: object): Promise<T> {
    const { accessToken, apiBaseUrl, timeoutMs } = this.config.asana;
    if (!accessToken) throw new AsanaApiError(path, 0, 'ASANA_ACCESS_TOKEN is not set.');

    const response = await this.reader.gate.run(() => {
      this.reader.requestCount += 1;
      return fetchWithTimeout(
        `${apiBaseUrl}${path}`,
        {
          method,
          headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: 'application/json',
            ...(data ? { 'Content-Type': 'application/json' } : {}),
          },
          body: data ? JSON.stringify(data) : undefined,
        },
        timeoutMs,
        'Asana',
      );
    });

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      let message = text.slice(0, 300);
      try {
        const parsed = JSON.parse(text) as { errors?: { message?: string }[] };
        message = parsed.errors?.[0]?.message ?? message;
      } catch {
        // Not JSON: the text itself is the best there is.
      }
      throw new AsanaApiError(path, response.status, message || response.statusText);
    }
    return (await response.json().catch(() => ({}))) as T;
  }
}
