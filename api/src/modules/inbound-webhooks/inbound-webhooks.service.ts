import { randomBytes } from 'node:crypto';

import {
  API_PREFIX,
  ApiRoutes,
  INBOUND_WEBHOOK_DEFAULT_TITLE,
  INBOUND_WEBHOOK_RECENT,
  INBOUND_WEBHOOK_TOKEN_BYTES,
  INBOUND_WEBHOOK_TOKEN_PREFIX,
  InboundWebhookOutcome,
  InboundWebhookRepeat,
  MAX_INBOUND_WEBHOOKS_PER_PROJECT,
  WorkspaceRole,
} from '@coretask/contracts';
import type {
  InboundWebhook,
  InboundWebhookDetail,
  InboundWebhookRequestRecord,
} from '@coretask/types';
import type { CreateInboundWebhookInput, UpdateInboundWebhookInput } from '@coretask/validation';
import { Injectable } from '@nestjs/common';
import type {
  InboundWebhook as InboundWebhookRow,
  InboundWebhookRequest,
  Prisma,
} from '@prisma/client';

import { AppException } from '../../common/exceptions/app.exception';
import type { ActorContext } from '../../common/types/api.types';
import { AppConfigService } from '../../config/app-config.service';
import { PrismaService } from '../../database/prisma.service';
import { isAssignable } from '../project-access/assignable';
import { ProjectAccessService } from '../project-access/project-access.service';

export const newInboundWebhookToken = () =>
  `${INBOUND_WEBHOOK_TOKEN_PREFIX}${randomBytes(INBOUND_WEBHOOK_TOKEN_BYTES).toString('base64url')}`;

/** Text a template field was saved with, or null when it says nothing. */
const optionalText = (value: string | null | undefined) =>
  value === undefined ? undefined : value?.trim() ? value.trim() : null;

/**
 * Customize › Webhooks: the URLs a project takes tasks at. Anyone who may
 * edit the project's tasks may set one up, see its URL and its requests, and
 * give it a new URL — the project's email address is handled the same way.
 */
@Injectable()
export class InboundWebhooksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly config: AppConfigService,
  ) {}

  async list(
    workspaceId: string,
    projectId: string,
    actor: ActorContext,
  ): Promise<InboundWebhook[]> {
    await this.requireEditor(workspaceId, projectId, actor);
    const rows = await this.prisma.inboundWebhook.findMany({
      where: { projectId },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((row) => this.describe(row));
  }

  async get(
    workspaceId: string,
    projectId: string,
    webhookId: string,
    actor: ActorContext,
  ): Promise<InboundWebhookDetail> {
    await this.requireEditor(workspaceId, projectId, actor);
    return this.detail(await this.find(projectId, webhookId));
  }

  async create(
    workspaceId: string,
    projectId: string,
    actor: ActorContext,
    input: CreateInboundWebhookInput,
  ): Promise<InboundWebhookDetail> {
    await this.requireEditor(workspaceId, projectId, actor);
    const count = await this.prisma.inboundWebhook.count({ where: { projectId } });
    if (count >= MAX_INBOUND_WEBHOOKS_PER_PROJECT) {
      throw AppException.conflict(
        'INBOUND_WEBHOOK_LIMIT_REACHED',
        `A project takes at most ${MAX_INBOUND_WEBHOOKS_PER_PROJECT} incoming webhooks.`,
      );
    }
    await this.checkPlacement(workspaceId, projectId, input.sectionId, input.assigneeId);

    const row = await this.prisma.inboundWebhook.create({
      data: {
        workspaceId,
        projectId,
        name: input.name.trim(),
        token: newInboundWebhookToken(),
        sectionId: input.sectionId ?? null,
        titleTemplate: input.titleTemplate?.trim() || INBOUND_WEBHOOK_DEFAULT_TITLE,
        descriptionTemplate: optionalText(input.descriptionTemplate) ?? null,
        keyTemplate: optionalText(input.keyTemplate) ?? null,
        onRepeat: input.onRepeat ?? InboundWebhookRepeat.IGNORE,
        assigneeId: input.assigneeId ?? null,
        dueInDays: input.dueInDays ?? null,
        createdById: actor.userId,
      },
    });
    return this.detail(row);
  }

  async update(
    workspaceId: string,
    projectId: string,
    webhookId: string,
    actor: ActorContext,
    input: UpdateInboundWebhookInput,
  ): Promise<InboundWebhookDetail> {
    await this.requireEditor(workspaceId, projectId, actor);
    await this.find(projectId, webhookId);
    await this.checkPlacement(workspaceId, projectId, input.sectionId, input.assigneeId);

    const data: Prisma.InboundWebhookUpdateInput = {
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
      ...(input.sectionId !== undefined ? { sectionId: input.sectionId } : {}),
      ...(input.titleTemplate !== undefined
        ? { titleTemplate: input.titleTemplate.trim() || INBOUND_WEBHOOK_DEFAULT_TITLE }
        : {}),
      ...(input.descriptionTemplate !== undefined
        ? { descriptionTemplate: optionalText(input.descriptionTemplate) }
        : {}),
      ...(input.keyTemplate !== undefined ? { keyTemplate: optionalText(input.keyTemplate) } : {}),
      ...(input.onRepeat !== undefined ? { onRepeat: input.onRepeat } : {}),
      ...(input.assigneeId !== undefined ? { assigneeId: input.assigneeId } : {}),
      ...(input.dueInDays !== undefined ? { dueInDays: input.dueInDays } : {}),
    };
    const row = await this.prisma.inboundWebhook.update({ where: { id: webhookId }, data });
    return this.detail(row);
  }

  /** A new URL: the old one stops working at once. */
  async resetUrl(
    workspaceId: string,
    projectId: string,
    webhookId: string,
    actor: ActorContext,
  ): Promise<InboundWebhookDetail> {
    await this.requireEditor(workspaceId, projectId, actor);
    await this.find(projectId, webhookId);
    const row = await this.prisma.inboundWebhook.update({
      where: { id: webhookId },
      data: { token: newInboundWebhookToken() },
    });
    return this.detail(row);
  }

  /** Gone with its requests; the tasks it made stay. */
  async remove(
    workspaceId: string,
    projectId: string,
    webhookId: string,
    actor: ActorContext,
  ): Promise<void> {
    await this.requireEditor(workspaceId, projectId, actor);
    await this.find(projectId, webhookId);
    await this.prisma.inboundWebhook.delete({ where: { id: webhookId } });
  }

  // -------------------------------------------------------------------------

  url(token: string): string {
    const apiUrl = this.config.http.apiUrl.replace(/\/$/, '');
    return `${apiUrl}${API_PREFIX}${ApiRoutes.inboundWebhooks.receive(token)}`;
  }

  describe(row: InboundWebhookRow): InboundWebhook {
    return {
      id: row.id,
      projectId: row.projectId,
      name: row.name,
      url: this.url(row.token),
      isActive: row.isActive,
      sectionId: row.sectionId,
      titleTemplate: row.titleTemplate,
      descriptionTemplate: row.descriptionTemplate,
      keyTemplate: row.keyTemplate,
      onRepeat:
        row.onRepeat === InboundWebhookRepeat.COMMENT
          ? InboundWebhookRepeat.COMMENT
          : InboundWebhookRepeat.IGNORE,
      assigneeId: row.assigneeId,
      dueInDays: row.dueInDays,
      receivedCount: row.receivedCount,
      lastReceivedAt: row.lastReceivedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
    };
  }

  private async detail(row: InboundWebhookRow): Promise<InboundWebhookDetail> {
    const recent = await this.prisma.inboundWebhookRequest.findMany({
      where: { webhookId: row.id },
      orderBy: { receivedAt: 'desc' },
      take: INBOUND_WEBHOOK_RECENT,
    });
    return { ...this.describe(row), recent: recent.map(describeRequest) };
  }

  private async find(projectId: string, webhookId: string): Promise<InboundWebhookRow> {
    const row = await this.prisma.inboundWebhook.findFirst({ where: { id: webhookId, projectId } });
    if (!row) throw AppException.notFound('RESOURCE_NOT_FOUND', 'No such webhook in this project.');
    return row;
  }

  /** The section is this project's, and the assignee may be given its tasks. */
  private async checkPlacement(
    workspaceId: string,
    projectId: string,
    sectionId: string | null | undefined,
    assigneeId: string | null | undefined,
  ): Promise<void> {
    if (sectionId) {
      const section = await this.prisma.section.findFirst({
        where: { id: sectionId, projectId },
        select: { id: true },
      });
      if (!section) {
        throw AppException.unprocessable(
          'VALIDATION_FAILED',
          'That section is not in this project.',
          {
            issues: [{ path: 'sectionId', message: 'Choose a section of this project.' }],
          },
        );
      }
    }
    if (assigneeId) {
      const member = await this.prisma.workspaceMember.findFirst({
        where: { workspaceId, userId: assigneeId, deactivatedAt: null },
        select: { userId: true, role: true },
      });
      const access = member
        ? await this.access.findAccess(workspaceId, projectId, {
            userId: member.userId,
            role: member.role,
          } as ActorContext)
        : null;
      // Held to the line every other way in is: a member of the project, or
      // the workspace's owner. Anyone else, and the task API would refuse
      // every request this webhook brings.
      if (!access || !(await isAssignable(this.prisma, workspaceId, [projectId], assigneeId))) {
        throw AppException.unprocessable(
          'VALIDATION_FAILED',
          'That person cannot be given this project’s tasks.',
          { issues: [{ path: 'assigneeId', message: 'Choose a member of this project.' }] },
        );
      }
    }
  }

  private async requireEditor(workspaceId: string, projectId: string, actor: ActorContext) {
    await this.access.requireAccess(workspaceId, projectId, actor, WorkspaceRole.MEMBER);
  }
}

export function describeRequest(row: InboundWebhookRequest): InboundWebhookRequestRecord {
  return {
    id: row.id,
    outcome: row.outcome as InboundWebhookOutcome,
    reason: row.reason,
    taskId: row.taskId,
    payload: row.payload,
    truncated: row.truncated,
    receivedAt: row.receivedAt.toISOString(),
  };
}
