import { Module } from '@nestjs/common';

import { AsanaApiClient } from './asana-api.client';
import { AsanaWebhookClient } from './asana-webhook.client';

/**
 * Asana's REST API for the importer and the page that starts it: reading, and
 * the webhook subscriptions that tell live sync when to read.
 */
@Module({
  providers: [AsanaApiClient, AsanaWebhookClient],
  exports: [AsanaApiClient, AsanaWebhookClient],
})
export class AsanaClientModule {}
