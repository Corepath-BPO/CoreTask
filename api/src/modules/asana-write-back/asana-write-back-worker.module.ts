import { Module } from '@nestjs/common';

import { AsanaClientModule } from '../../integrations/asana/asana.module';
import { AsanaWriteClientModule } from '../../integrations/asana/asana-write.module';
import { StorageModule } from '../../integrations/storage/storage.module';

import { AsanaWriteBackCaptureModule } from './asana-write-back-capture.module';
import { AsanaWriteBackLedgerModule } from './asana-write-back-ledger.module';
import { AsanaWriteBackSender } from './asana-write-back.sender';

/** The worker side of write-back: picking changes out of events, and sending them. */
@Module({
  imports: [
    AsanaClientModule,
    AsanaWriteClientModule,
    AsanaWriteBackLedgerModule,
    AsanaWriteBackCaptureModule,
    // A file's bytes, read from storage to upload to Asana.
    StorageModule,
  ],
  providers: [AsanaWriteBackSender],
  exports: [AsanaWriteBackCaptureModule, AsanaWriteBackSender, AsanaWriteBackLedgerModule],
})
export class AsanaWriteBackWorkerModule {}
