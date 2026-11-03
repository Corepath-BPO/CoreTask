import { Module } from '@nestjs/common';

import { AsanaClientModule } from '../../integrations/asana/asana.module';
import { AsanaWriteClientModule } from '../../integrations/asana/asana-write.module';

import { AsanaWriteBackLedgerModule } from './asana-write-back-ledger.module';
import { AsanaWriteBackCapture } from './asana-write-back.capture';
import { AsanaWriteBackSender } from './asana-write-back.sender';

/** The worker side of write-back: picking changes out of events, and sending them. */
@Module({
  imports: [AsanaClientModule, AsanaWriteClientModule, AsanaWriteBackLedgerModule],
  providers: [AsanaWriteBackCapture, AsanaWriteBackSender],
  exports: [AsanaWriteBackCapture, AsanaWriteBackSender, AsanaWriteBackLedgerModule],
})
export class AsanaWriteBackWorkerModule {}
