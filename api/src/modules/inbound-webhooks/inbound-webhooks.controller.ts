import {
  INBOUND_WEBHOOK_DEFAULT_TITLE,
  INBOUND_WEBHOOK_MAX_DUE_DAYS,
  INBOUND_WEBHOOK_REPEATS,
  InboundWebhookOutcome,
} from '@coretask/contracts';
import type { InboundWebhook, InboundWebhookDetail, InboundWebhookReceipt } from '@coretask/types';
import { createInboundWebhookSchema, updateInboundWebhookSchema } from '@coretask/validation';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';

import { ApiErrorResponseDoc } from '../../common/decorators/api-envelope.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { Actor } from '../../common/decorators/workspace.decorator';
import type { ActorContext } from '../../common/types/api.types';
import { parseBody } from '../../common/utils/zod-body.util';
import { WorkspaceMemberGuard } from '../workspace-members/workspace-member.guard';

import { InboundWebhookReceiver } from './inbound-webhook-receiver.service';
import { InboundWebhooksService } from './inbound-webhooks.service';

/** Swagger's picture of the body; `createInboundWebhookSchema` is what validates it. */
class InboundWebhookBodyDoc {
  @ApiProperty({ example: 'GHL new leads', maxLength: 80 })
  name!: string;

  @ApiPropertyOptional({ format: 'uuid', nullable: true, description: 'First section when null.' })
  sectionId?: string | null;

  @ApiPropertyOptional({
    example: 'New lead: {{ full_name || email }}',
    description: `\`{{ field }}\` placeholders over what is posted; \`||\` tries the next, a quoted option is literal. Default: \`${INBOUND_WEBHOOK_DEFAULT_TITLE}\`.`,
  })
  titleTemplate?: string;

  @ApiPropertyOptional({
    nullable: true,
    example: 'Phone: {{ phone }}\nSource: {{ contact_source }}',
    description: 'Null: every field posted, one per line.',
  })
  descriptionTemplate?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    example: '{{ contact_id }}',
    description: 'Requests with the same key make one task; `onRepeat` says what the rest do.',
  })
  keyTemplate?: string | null;

  @ApiPropertyOptional({ enum: INBOUND_WEBHOOK_REPEATS })
  onRepeat?: string;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  assigneeId?: string | null;

  @ApiPropertyOptional({ nullable: true, minimum: 0, maximum: INBOUND_WEBHOOK_MAX_DUE_DAYS })
  dueInDays?: number | null;

  @ApiPropertyOptional({ description: 'Update only. Off, requests are answered 403.' })
  isActive?: boolean;
}

@ApiTags('Projects')
@ApiBearerAuth()
@Controller('workspaces/:workspaceId/projects/:projectId/inbound-webhooks')
@UseGuards(WorkspaceMemberGuard)
@ApiParam({ name: 'workspaceId', format: 'uuid' })
@ApiParam({ name: 'projectId', format: 'uuid' })
@ApiErrorResponseDoc(401, 'Missing or invalid access token')
@ApiErrorResponseDoc(403, 'The caller cannot edit this project’s tasks')
@ApiErrorResponseDoc(404, 'The project, or the webhook, is not visible to the caller')
export class InboundWebhooksController {
  constructor(private readonly webhooks: InboundWebhooksService) {}

  @Get()
  @ApiOperation({ summary: 'The URLs this project takes tasks at' })
  list(
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Actor() actor: ActorContext,
  ): Promise<InboundWebhook[]> {
    return this.webhooks.list(workspaceId, projectId, actor);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Give the project a new incoming webhook URL' })
  @ApiBody({ type: InboundWebhookBodyDoc })
  @ApiErrorResponseDoc(409, 'The project has the maximum number of incoming webhooks')
  @ApiErrorResponseDoc(422, 'Validation failed')
  create(
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Actor() actor: ActorContext,
    @Body() body: unknown,
  ): Promise<InboundWebhookDetail> {
    const input = parseBody(createInboundWebhookSchema, body, 'The webhook is invalid.');
    return this.webhooks.create(workspaceId, projectId, actor, input);
  }

  @Get(':webhookId')
  @ApiOperation({ summary: 'One webhook, with the requests it last received' })
  @ApiParam({ name: 'webhookId', format: 'uuid' })
  get(
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('webhookId', ParseUUIDPipe) webhookId: string,
    @Actor() actor: ActorContext,
  ): Promise<InboundWebhookDetail> {
    return this.webhooks.get(workspaceId, projectId, webhookId, actor);
  }

  @Patch(':webhookId')
  @ApiOperation({ summary: 'Change what a webhook’s requests become' })
  @ApiParam({ name: 'webhookId', format: 'uuid' })
  @ApiBody({ type: InboundWebhookBodyDoc })
  @ApiErrorResponseDoc(422, 'Validation failed')
  update(
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('webhookId', ParseUUIDPipe) webhookId: string,
    @Actor() actor: ActorContext,
    @Body() body: unknown,
  ): Promise<InboundWebhookDetail> {
    const input = parseBody(updateInboundWebhookSchema, body, 'The change is invalid.');
    return this.webhooks.update(workspaceId, projectId, webhookId, actor, input);
  }

  @Post(':webhookId/url')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Give a webhook a new URL',
    description: 'The old URL stops working at once; tools that use it need the new one.',
  })
  @ApiParam({ name: 'webhookId', format: 'uuid' })
  resetUrl(
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('webhookId', ParseUUIDPipe) webhookId: string,
    @Actor() actor: ActorContext,
  ): Promise<InboundWebhookDetail> {
    return this.webhooks.resetUrl(workspaceId, projectId, webhookId, actor);
  }

  @Delete(':webhookId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a webhook; the tasks it made stay' })
  @ApiParam({ name: 'webhookId', format: 'uuid' })
  remove(
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('webhookId', ParseUUIDPipe) webhookId: string,
    @Actor() actor: ActorContext,
  ): Promise<void> {
    return this.webhooks.remove(workspaceId, projectId, webhookId, actor);
  }
}

/**
 * Where a tool posts. No account and no header: the token in the path is the
 * credential, which is what lets GoHighLevel's plain Webhook action, or any
 * tool that can only be given a URL, add tasks. Throttled per URL, not per
 * address, since many tools post from the same few servers.
 */
@ApiTags('Projects')
@Controller('inbound/webhooks')
export class InboundWebhookReceiveController {
  constructor(private readonly receiver: InboundWebhookReceiver) {}

  @Public()
  @Post(':hookToken')
  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Add a task through an incoming webhook URL',
    description:
      'A JSON object or form fields. 201 with `{ outcome: "TASK_CREATED", taskId }`; 200 when the webhook’s key matched an earlier task (`DUPLICATE` or `COMMENTED`).',
  })
  @ApiParam({ name: 'hookToken', example: 'cth_…' })
  @ApiErrorResponseDoc(403, 'The webhook is turned off, or its project is archived')
  @ApiErrorResponseDoc(404, 'No webhook has this URL')
  @ApiErrorResponseDoc(422, 'Not a JSON object or form fields, or no task could be made from it')
  async receive(
    @Param('hookToken') token: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<InboundWebhookReceipt> {
    const receipt = await this.receiver.receive(token, body);
    res.status(
      receipt.outcome === InboundWebhookOutcome.TASK_CREATED ? HttpStatus.CREATED : HttpStatus.OK,
    );
    return receipt;
  }
}
