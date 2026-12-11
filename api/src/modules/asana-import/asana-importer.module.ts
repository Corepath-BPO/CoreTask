import { Module } from '@nestjs/common';

import { AsanaClientModule } from '../../integrations/asana/asana.module';
import { StorageModule } from '../../integrations/storage/storage.module';
import { RealtimeRelayPublisher } from '../../websocket/realtime-relay.publisher';
import { AsanaWriteBackLedgerModule } from '../asana-write-back/asana-write-back-ledger.module';

import { AsanaImporter } from './asana-importer.service';
import { AsanaLiveSyncService } from './asana-live-sync.service';
import { AsanaWebhooksService } from './asana-webhooks.service';

/** The worker side of the Asana import, and of its live sync. */
@Module({
  imports: [AsanaClientModule, StorageModule, AsanaWriteBackLedgerModule],
  providers: [AsanaImporter, AsanaLiveSyncService, AsanaWebhooksService, RealtimeRelayPublisher],
  exports: [AsanaImporter, AsanaLiveSyncService],
})
export class AsanaImporterModule {}
