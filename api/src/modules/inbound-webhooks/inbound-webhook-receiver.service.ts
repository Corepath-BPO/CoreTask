import {
  INBOUND_WEBHOOK_KEY_TEMPLATE_MAX,
  INBOUND_WEBHOOK_LISTED_FIELDS,
  INBOUND_WEBHOOK_PAYLOAD_KEEP_BYTES,
  InboundWebhookOutcome,
  InboundWebhookRepeat,
  RICH_TEXT_MAX_LENGTH,
  TASK_TITLE_MAX_LENGTH,
  WorkspaceRole,
  hasAtLeastRole,
  isInboundWebhookToken,
  listInboundFields,
  renderInboundTemplate,
} from '@coretask/contracts';
import type { InboundWebhookReceipt } from '@coretask/types';
import { HttpException, Injectable } from '@nestjs/common';
import { Prisma, type InboundWebhook } from '@prisma/client';

import { AppException } from '../../common/exceptions/app.exception';
import type { ActorContext } from '../../common/types/api.types';
import { escapeHtml, plainTextToHtml } from '../../common/utils/rich-text.util';
import { PrismaService } from '../../database/prisma.service';
import { CommentsService } from '../comments/comments.service';
import { isAssignable } from '../project-access/assignable';
import { ProjectAccessService } from '../project-access/project-access.service';
import { TasksService } from '../tasks/tasks.service';

/** Requests remembered per webhook beyond those that made a task under a key. */
export const KEEP_REQUESTS = 50;
/** What a request's row says while its task is being made. */
const RECEIVING = 'Still being read.';
/** A refusal: recorded, answered 422, and not worth the caller's retry. */
class Refusal extends Error {}

/** The webhook a token opens, with what the receiver needs of its project. */
type Webhook = InboundWebhook & { project: { archivedAt: Date | null } };

interface Kept {
  payload: Prisma.InputJsonValue;
  truncated: boolean;
}

/**
 * Requests to a webhook URL, as a tool posts them: JSON, or form fields.
 *
 * Each becomes a task in the webhook's project, named and described by its
 * templates, under the name of whoever set the webhook up while they may
 * still add tasks there — else the workspace's owner — and saying which
 * webhook brought it. A request whose key already made a task is ignored or
 * becomes a comment on that task, as the webhook says. Every request is
 * recorded with what was posted, for the panel to show and map fields from.
 */
@Injectable()
export class InboundWebhookReceiver {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly tasks: TasksService,
    private readonly comments: CommentsService,
  ) {}

  async receive(token: string, body: unknown): Promise<InboundWebhookReceipt> {
    const webhook = isInboundWebhookToken(token)
      ? await this.prisma.inboundWebhook.findUnique({
          where: { token },
          include: { project: { select: { archivedAt: true } } },
        })
      : null;
    if (!webhook) {
      throw AppException.notFound(
        'RESOURCE_NOT_FOUND',
        'No webhook has this URL. It may have been given a new one.',
      );
    }

    const kept = keep(body);
    if (!isPlainObject(body)) {
      const reason = 'Send one JSON object, or form fields, per request.';
      await this.record(webhook, InboundWebhookOutcome.REJECTED, reason, kept);
      throw AppException.unprocessable('VALIDATION_FAILED', reason);
    }
    if (!webhook.isActive || webhook.project.archivedAt) {
      const reason = webhook.isActive ? 'The project is archived.' : 'The webhook is turned off.';
      await this.record(webhook, InboundWebhookOutcome.REJECTED, reason, kept);
      throw AppException.forbidden('INBOUND_WEBHOOK_TURNED_OFF', reason);
    }

    const key = this.keyOf(webhook, body);
    if (key) {
      const earlier = await this.earlierTask(webhook.id, key);
      if (earlier !== undefined) return this.repeat(webhook, body, kept, earlier);
    }

    /*
     * The record comes first, holding the key, which is unique per webhook:
     * a tool's retry racing the original stops here rather than making a
     * second task.
     */
    let recordId: string;
    try {
      recordId = (
        await this.prisma.inboundWebhookRequest.create({
          data: {
            webhookId: webhook.id,
            outcome: InboundWebhookOutcome.REJECTED,
            reason: RECEIVING,
            key,
            payload: kept.payload,
            truncated: kept.truncated,
          },
          select: { id: true },
        })
      ).id;
    } catch (error) {
      if (key && error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return this.repeat(webhook, body, kept, (await this.earlierTask(webhook.id, key)) ?? null);
      }
      throw error;
    }

    try {
      const actor = await this.actorFor(webhook);
      const sectionId = await this.sectionFor(webhook);
      const assigneeId = await this.assigneeFor(webhook);
      const task = await this.tasks.create(webhook.workspaceId, actor, {
        title: this.titleOf(webhook, body),
        description: this.contentOf(webhook, body, true),
        projectId: webhook.projectId,
        ...(sectionId ? { sectionId } : {}),
        ...(assigneeId ? { assigneeId } : {}),
        ...(webhook.dueInDays !== null ? { dueDate: dayFromNow(webhook.dueInDays) } : {}),
      });
      await this.settle(recordId, webhook, InboundWebhookOutcome.TASK_CREATED, null, task.id);
      return { outcome: InboundWebhookOutcome.TASK_CREATED, taskId: task.id };
    } catch (error) {
      if (!isFinal(error)) {
        // Not this request's fault: forget it, so the tool's retry runs anew.
        await this.prisma.inboundWebhookRequest
          .delete({ where: { id: recordId } })
          .catch(() => undefined);
        throw error;
      }
      const reason = (error as Error).message.slice(0, 300);
      await this.settle(recordId, webhook, InboundWebhookOutcome.REJECTED, reason, null, true);
      throw AppException.unprocessable('INBOUND_WEBHOOK_REFUSED', reason);
    }
  }

  // -------------------------------------------------------------------------

  /**
   * A request whose key made a task already. `taskId` null: the first request
   * under the key is still making it.
   */
  private async repeat(
    webhook: Webhook,
    payload: Record<string, unknown>,
    kept: Kept,
    taskId: string | null,
  ): Promise<InboundWebhookReceipt> {
    if (webhook.onRepeat !== InboundWebhookRepeat.COMMENT || !taskId) {
      await this.record(webhook, InboundWebhookOutcome.DUPLICATE, null, kept, taskId);
      return { outcome: InboundWebhookOutcome.DUPLICATE, taskId };
    }
    try {
      const actor = await this.actorFor(webhook);
      const lead = `<p><em>Sent again through the “${escapeHtml(webhook.name)}” webhook:</em></p>`;
      await this.comments.createForTask(webhook.workspaceId, actor, taskId, {
        body: cap(lead + this.contentOf(webhook, payload, false), RICH_TEXT_MAX_LENGTH),
      });
    } catch (error) {
      if (!isFinal(error)) throw error;
      const reason = (error as Error).message.slice(0, 300);
      await this.record(webhook, InboundWebhookOutcome.REJECTED, reason, kept, taskId);
      throw AppException.unprocessable('INBOUND_WEBHOOK_REFUSED', reason);
    }
    await this.record(webhook, InboundWebhookOutcome.COMMENTED, null, kept, taskId);
    return { outcome: InboundWebhookOutcome.COMMENTED, taskId };
  }

  private keyOf(webhook: Webhook, payload: Record<string, unknown>): string | null {
    if (!webhook.keyTemplate) return null;
    const key = renderInboundTemplate(webhook.keyTemplate, payload).trim();
    return key ? key.slice(0, INBOUND_WEBHOOK_KEY_TEMPLATE_MAX) : null;
  }

  /**
   * The task a key made, while it is still here: its id; null while the
   * first request under the key is still making it; undefined when there is
   * none, or it was deleted — then the key is let go, for this request to
   * make a new one.
   */
  private async earlierTask(webhookId: string, key: string): Promise<string | null | undefined> {
    const row = await this.prisma.inboundWebhookRequest.findUnique({
      where: { webhookId_key: { webhookId, key } },
      select: {
        id: true,
        outcome: true,
        reason: true,
        taskId: true,
        task: { select: { archivedAt: true } },
      },
    });
    if (!row) return undefined;
    if (row.taskId && row.task && !row.task.archivedAt) return row.taskId;
    if (row.outcome === InboundWebhookOutcome.REJECTED && row.reason === RECEIVING) return null;
    await this.prisma.inboundWebhookRequest.updateMany({
      where: { id: row.id, key },
      data: { key: null },
    });
    return undefined;
  }

  private titleOf(webhook: Webhook, payload: Record<string, unknown>): string {
    const title = renderInboundTemplate(webhook.titleTemplate, payload).replace(/\s+/g, ' ').trim();
    return (title || `Request from ${webhook.name}`).slice(0, TASK_TITLE_MAX_LENGTH);
  }

  /**
   * The description template filled in, or every field posted, one per line;
   * a task's says which webhook brought it.
   */
  private contentOf(webhook: Webhook, payload: Record<string, unknown>, credit: boolean): string {
    const footer = credit
      ? `<p><em>Added by the “${escapeHtml(webhook.name)}” webhook.</em></p>`
      : '';
    const room = RICH_TEXT_MAX_LENGTH - footer.length - 200;

    if (webhook.descriptionTemplate) {
      const text = renderInboundTemplate(webhook.descriptionTemplate, payload).trim();
      return cap(text ? plainTextToHtml(text) : '', room) + footer;
    }

    let lines = '';
    for (const field of listInboundFields(payload, INBOUND_WEBHOOK_LISTED_FIELDS)) {
      if (!field.text) continue;
      const line = `<p><strong>${escapeHtml(field.path)}</strong>: ${escapeHtml(field.text.slice(0, 1_000))}</p>`;
      if (lines.length + line.length > room) break;
      lines += line;
    }
    return lines + footer;
  }

  /**
   * Whoever set the webhook up, while they may still add tasks to the
   * project; else the workspace's longest-standing owner.
   */
  private async actorFor(webhook: Webhook): Promise<ActorContext> {
    if (webhook.createdById) {
      const author = await this.memberActor(webhook, webhook.createdById);
      if (author) {
        const access = await this.access.findAccess(webhook.workspaceId, webhook.projectId, author);
        if (access && hasAtLeastRole(access.effectiveRole, WorkspaceRole.MEMBER)) return author;
      }
    }
    const owner = await this.prisma.workspaceMember.findFirst({
      where: { workspaceId: webhook.workspaceId, role: WorkspaceRole.OWNER, deactivatedAt: null },
      orderBy: { createdAt: 'asc' },
      select: { userId: true, role: true },
    });
    if (!owner) throw new Refusal('Nobody in the workspace can take these requests.');
    return { userId: owner.userId, role: owner.role } as ActorContext;
  }

  /**
   * The chosen assignee, while they may still be given the project's tasks —
   * else nobody, so someone who has left the project costs a lead its
   * assignee, not its task.
   */
  private async assigneeFor(webhook: Webhook): Promise<string | null> {
    if (!webhook.assigneeId) return null;
    const member = await this.memberActor(webhook, webhook.assigneeId);
    if (!member) return null;
    const access = await this.access.findAccess(webhook.workspaceId, webhook.projectId, member);
    if (!access) return null;
    const assignable = await isAssignable(
      this.prisma,
      webhook.workspaceId,
      [webhook.projectId],
      member.userId,
    );
    return assignable ? member.userId : null;
  }

  private async memberActor(webhook: Webhook, userId: string): Promise<ActorContext | null> {
    const member = await this.prisma.workspaceMember.findFirst({
      where: { workspaceId: webhook.workspaceId, userId, deactivatedAt: null },
      select: { userId: true, role: true },
    });
    return member ? ({ userId: member.userId, role: member.role } as ActorContext) : null;
  }

  private async sectionFor(webhook: Webhook): Promise<string | null> {
    if (webhook.sectionId) {
      const chosen = await this.prisma.section.findFirst({
        where: { id: webhook.sectionId, projectId: webhook.projectId },
        select: { id: true },
      });
      if (chosen) return chosen.id;
    }
    const first = await this.prisma.section.findFirst({
      where: { projectId: webhook.projectId },
      orderBy: { position: 'asc' },
      select: { id: true },
    });
    return first?.id ?? null;
  }

  /** A request answered without making a task: one row, counted. */
  private async record(
    webhook: Webhook,
    outcome: InboundWebhookOutcome,
    reason: string | null,
    kept: Kept,
    taskId: string | null = null,
  ): Promise<void> {
    await this.prisma.inboundWebhookRequest.create({
      data: {
        webhookId: webhook.id,
        outcome,
        reason,
        taskId,
        payload: kept.payload,
        truncated: kept.truncated,
      },
    });
    await this.counted(webhook);
  }

  /** The outcome of a request whose row came first. A refused one lets its key go. */
  private async settle(
    recordId: string,
    webhook: Webhook,
    outcome: InboundWebhookOutcome,
    reason: string | null,
    taskId: string | null,
    releaseKey = false,
  ): Promise<void> {
    await this.prisma.inboundWebhookRequest.update({
      where: { id: recordId },
      data: { outcome, reason, taskId, ...(releaseKey ? { key: null } : {}) },
    });
    await this.counted(webhook);
  }

  /** Counts the request, and forgets the oldest of those no key holds on to. */
  private async counted(webhook: Webhook): Promise<void> {
    await this.prisma.inboundWebhook.update({
      where: { id: webhook.id },
      data: { receivedCount: { increment: 1 }, lastReceivedAt: new Date() },
    });
    const stale = await this.prisma.inboundWebhookRequest.findMany({
      where: { webhookId: webhook.id, key: null },
      orderBy: { receivedAt: 'desc' },
      skip: KEEP_REQUESTS,
      select: { id: true },
    });
    if (stale.length > 0) {
      await this.prisma.inboundWebhookRequest.deleteMany({
        where: { id: { in: stale.map((row) => row.id) } },
      });
    }
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A refusal, or a request the app itself turned down: final, so not retried. */
function isFinal(error: unknown): boolean {
  return error instanceof Refusal || (error instanceof HttpException && error.getStatus() < 500);
}

/**
 * What is kept of a request: all of it when it fits, else its fields, each
 * by its path, until they fill the room — enough to map fields from.
 */
export function keep(body: unknown): Kept {
  const whole = body === undefined ? null : body;
  const text = JSON.stringify(whole) ?? 'null';
  if (text.length <= INBOUND_WEBHOOK_PAYLOAD_KEEP_BYTES) {
    return { payload: whole as Prisma.InputJsonValue, truncated: false };
  }
  const fields: Record<string, string> = {};
  let size = 2;
  for (const field of listInboundFields(whole)) {
    const entry = { [field.path]: field.text.slice(0, 500) };
    const added = JSON.stringify(entry).length;
    if (size + added > INBOUND_WEBHOOK_PAYLOAD_KEEP_BYTES) break;
    Object.assign(fields, entry);
    size += added;
  }
  return { payload: fields, truncated: true };
}

/** At most `max` characters, cut after the last whole paragraph that fits. */
function cap(html: string, max: number): string {
  if (html.length <= max) return html;
  const end = html.lastIndexOf('</p>', max - 4);
  return end < 0 ? '' : html.slice(0, end + 4);
}

/** `YYYY-MM-DD`, N days from now, as the task API takes a due date. */
function dayFromNow(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}
