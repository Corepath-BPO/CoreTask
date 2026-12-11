import { Module } from '@nestjs/common';

import { AsanaClientModule } from '../../integrations/asana/asana.module';
import { ImportQueue } from '../../jobs/import/import.queue';
import { WorkspaceMembersModule } from '../workspace-members/workspace-members.module';
import { WorkspacesModule } from '../workspaces/workspaces.module';

import { AsanaImportController } from './asana-import.controller';
import { AsanaImportService } from './asana-import.service';
import { AsanaWebhookController } from './asana-webhook.controller';
import { AsanaWebhookReceiver } from './asana-webhook.receiver';
import { AsanaWebhooksService } from './asana-webhooks.service';

/**
 * The request side of the Asana import: who may start one, how it is going,
 * and the address Asana's webhooks call.
 */
@Module({
  imports: [AsanaClientModule, WorkspacesModule, WorkspaceMembersModule],
  controllers: [AsanaImportController, AsanaWebhookController],
  providers: [AsanaImportService, AsanaWebhookReceiver, AsanaWebhooksService, ImportQueue],
})
export class AsanaImportModule {}
