import { Module } from '@nestjs/common';

import { CommentsModule } from '../comments/comments.module';
import { ProjectAccessModule } from '../project-access/project-access.module';
import { TasksModule } from '../tasks/tasks.module';
import { WorkspaceMembersModule } from '../workspace-members/workspace-members.module';

import { InboundWebhookReceiver } from './inbound-webhook-receiver.service';
import {
  InboundWebhookReceiveController,
  InboundWebhooksController,
} from './inbound-webhooks.controller';
import { InboundWebhooksService } from './inbound-webhooks.service';

/** Incoming webhooks: URLs a project takes tasks at, and the requests they receive. */
@Module({
  imports: [TasksModule, CommentsModule, ProjectAccessModule, WorkspaceMembersModule],
  controllers: [InboundWebhooksController, InboundWebhookReceiveController],
  providers: [InboundWebhooksService, InboundWebhookReceiver],
})
export class InboundWebhooksModule {}
