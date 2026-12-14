import { Injectable, Logger } from '@nestjs/common';

import { fetchWithTimeout } from '../../common/utils/http.util';
import { AppConfigService } from '../../config/app-config.service';

import { AsanaApiClient, AsanaApiError, type AsanaParams } from './asana-api.client';
import type { AsanaStory, AsanaTask } from './asana.types';

/** Retries for a 429, which Asana answers with how long to wait. */
const MAX_RATE_LIMIT_RETRIES = 8;
/** Retries for a 5xx or a dropped connection, for a write that is safe to repeat. */
const MAX_REPEAT_RETRIES = 3;
const REPEAT_RETRY_BASE_MS = 2_000;
const DEFAULT_RETRY_AFTER_S = 30;

/**
 * Asana did not say whether it took the write: the connection dropped, or
 * it answered with a 5xx. For an update that is safe to send again; for a
 * create or a comment it may already be there, so it is not sent blind.
 */
export class AsanaWriteUncertainError extends AsanaApiError {
  constructor(path: string, status: number, message: string) {
    super(path, status, message);
    this.name = 'AsanaWriteUncertainError';
  }
}

/** What a task write may set. Asana's own field names. */
export interface AsanaTaskWrite {
  name?: string;
  html_notes?: string;
  notes?: string;
  completed?: boolean;
  assignee?: string | null;
  due_on?: string | null;
  due_at?: string | null;
  start_on?: string | null;
  start_at?: string | null;
  projects?: string[];
  /** Create-only: the project and the section a new task goes straight into. */
  memberships?: { project: string; section: string }[];
  workspace?: string;
  /**
   * By field gid: text, a number, an option gid, option gids, `{ date }`,
   * user gids, or null to clear.
   */
  custom_fields?: Record<string, AsanaFieldWrite>;
}

/** One custom field's value, the way Asana takes it on a task. */
export type AsanaFieldWrite = string | number | string[] | { date: string } | null;

/** Where `addTask` puts a task: before or after another, or at the top. */
export interface AsanaSectionPlace {
  insert_before?: string;
  insert_after?: string;
}

/**
 * Asana's REST API for writing: only what the write-back sender needs.
 *
 * Kept apart from `AsanaApiClient`, which stays read-only by construction, so
 * nothing that imports from Asana can change it. This one has its own module,
 * which only the sender's imports, and the sender checks first that the
 * task's project is one a super admin chose to send. Requests go through the
 * read client's gate: one
 * token's budget, and a 429 holds reads and writes alike.
 *
 * The token goes in the Authorization header and nowhere else.
 */
@Injectable()
export class AsanaWriteClient {
  private readonly logger = new Logger(AsanaWriteClient.name);
  /** Replaced in tests so a retry does not really wait. */
  wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  constructor(
    private readonly config: AppConfigService,
    private readonly reader: AsanaApiClient,
  ) {}

  /** A top-level task in a project. Not repeated on an uncertain answer. */
  createTask(data: AsanaTaskWrite, optFields: string): Promise<AsanaTask> {
    return this.send('POST', '/tasks', data, { opt_fields: optFields }, false);
  }

  /** A subtask under `parentGid`. Not repeated on an uncertain answer. */
  createSubtask(parentGid: string, data: AsanaTaskWrite, optFields: string): Promise<AsanaTask> {
    return this.send(
      'POST',
      `/tasks/${parentGid}/subtasks`,
      data,
      { opt_fields: optFields },
      false,
    );
  }

  /** Sets the fields given and leaves the rest. Safe to repeat. */
  updateTask(gid: string, data: AsanaTaskWrite, optFields: string): Promise<AsanaTask> {
    return this.send('PUT', `/tasks/${gid}`, data, { opt_fields: optFields }, true);
  }

  /**
   * Puts a task in a project, straight into the section given. Safe to
   * repeat: a task already there is only moved to that place.
   */
  async addToProject(
    taskGid: string,
    projectGid: string,
    place: AsanaSectionPlace & { section?: string } = {},
  ) {
    await this.send(
      'POST',
      `/tasks/${taskGid}/addProject`,
      { project: projectGid, ...place },
      {},
      true,
    );
  }

  /**
   * Moves a task into a section of a project it is in, out of any other
   * section there. Safe to repeat: the task ends in the same place.
   */
  async addToSection(sectionGid: string, taskGid: string, place: AsanaSectionPlace = {}) {
    await this.send(
      'POST',
      `/sections/${sectionGid}/addTask`,
      { task: taskGid, ...place },
      {},
      true,
    );
  }

  /** A comment on a task. Not repeated on an uncertain answer. */
  addComment(taskGid: string, htmlText: string): Promise<AsanaStory> {
    return this.send(
      'POST',
      `/tasks/${taskGid}/stories`,
      { html_text: htmlText },
      { opt_fields: 'created_at,created_by' },
      false,
    );
  }

  /** Adds a tag the task does not have yet. Safe to repeat. */
  async addTag(taskGid: string, tagGid: string): Promise<void> {
    await this.send('POST', `/tasks/${taskGid}/addTag`, { tag: tagGid }, {}, true);
  }

  /** Takes a tag off a task. Safe to repeat. */
  async removeTag(taskGid: string, tagGid: string): Promise<void> {
    await this.send('POST', `/tasks/${taskGid}/removeTag`, { tag: tagGid }, {}, true);
  }

  /** A tag of this name in the workspace. Not repeated on an uncertain answer. */
  createTag(workspaceGid: string, name: string): Promise<{ gid: string; name?: string }> {
    return this.send(
      'POST',
      '/tags',
      { workspace: workspaceGid, name },
      { opt_fields: 'name' },
      false,
    );
  }

  /** A file uploaded to a task. Not repeated on an uncertain answer. */
  uploadAttachment(
    taskGid: string,
    file: { name: string; mimeType: string; bytes: Buffer },
  ): Promise<{ gid: string; name?: string }> {
    const form = new FormData();
    form.set('parent', taskGid);
    form.set('resource_subtype', 'asana');
    form.set('file', new Blob([new Uint8Array(file.bytes)], { type: file.mimeType }), file.name);
    return this.send('POST', '/attachments', form, { opt_fields: 'name,size' }, false);
  }

  /**
   * Deletes the task: into Asana's trash, with its subtasks, where it can be
   * brought back for 30 days. Safe to repeat; one already gone is not an error.
   */
  async deleteTask(gid: string): Promise<void> {
    try {
      await this.send('DELETE', `/tasks/${gid}`, null, {}, true);
    } catch (error) {
      if (error instanceof AsanaApiError && error.status === 404) return;
      throw error;
    }
  }

  private async send<T>(
    method: 'POST' | 'PUT' | 'DELETE',
    path: string,
    data: object | FormData | null,
    params: AsanaParams,
    repeatable: boolean,
  ): Promise<T> {
    const { accessToken, apiBaseUrl, timeoutMs } = this.config.asana;
    if (!accessToken) throw new AsanaApiError(path, 0, 'ASANA_ACCESS_TOKEN is not set.');

    const url = new URL(`${apiBaseUrl}${path}`);
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }

    let rateLimited = 0;
    let repeated = 0;

    for (;;) {
      let response: Response;
      try {
        response = await this.reader.gate.run(() => {
          this.reader.requestCount += 1;
          return fetchWithTimeout(
            url.toString(),
            {
              method,
              // A form sets its own content type, with its boundary.
              headers: {
                Authorization: `Bearer ${accessToken}`,
                Accept: 'application/json',
                ...(data === null || data instanceof FormData
                  ? {}
                  : { 'Content-Type': 'application/json' }),
              },
              ...(data === null
                ? {}
                : { body: data instanceof FormData ? data : JSON.stringify({ data }) }),
            },
            timeoutMs,
            'Asana',
          );
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!repeatable || repeated >= MAX_REPEAT_RETRIES) {
          throw new AsanaWriteUncertainError(path, 0, message);
        }
        repeated += 1;
        await this.wait(REPEAT_RETRY_BASE_MS * 2 ** (repeated - 1));
        continue;
      }

      // Refused before Asana did anything: always safe to send again.
      if (response.status === 429 && rateLimited < MAX_RATE_LIMIT_RETRIES) {
        rateLimited += 1;
        const seconds = Number(response.headers.get('retry-after') ?? DEFAULT_RETRY_AFTER_S);
        const ms = (Number.isFinite(seconds) ? seconds : DEFAULT_RETRY_AFTER_S) * 1_000;
        this.logger.warn({ path, waitMs: ms }, 'Asana rate limit reached; pausing');
        await discard(response);
        this.reader.gate.pause(ms);
        continue;
      }

      if (response.status >= 500) {
        const message = await errorMessage(response);
        if (!repeatable || repeated >= MAX_REPEAT_RETRIES) {
          throw new AsanaWriteUncertainError(path, response.status, message);
        }
        repeated += 1;
        await this.wait(REPEAT_RETRY_BASE_MS * 2 ** (repeated - 1));
        continue;
      }

      if (!response.ok) {
        throw new AsanaApiError(path, response.status, await errorMessage(response));
      }

      const body = (await response.json()) as { data: T };
      return body.data;
    }
  }
}

/** Lets go of a body nobody will read, so its connection can be reused. */
async function discard(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

async function errorMessage(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { errors?: { message?: string }[] };
    return body.errors?.[0]?.message ?? response.statusText;
  } catch {
    return response.statusText || 'No details.';
  }
}
