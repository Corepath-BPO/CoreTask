import { Module } from '@nestjs/common';

import { AsanaWriteBackLedgerModule } from './asana-write-back-ledger.module';
import { AsanaWriteBackCapture } from './asana-write-back.capture';

/**
 * Recording what to send to Asana. In the worker for the changes events say,
 * and in the API for a task's tags, which raise no event.
 */
@Module({
  imports: [AsanaWriteBackLedgerModule],
  providers: [AsanaWriteBackCapture],
  exports: [AsanaWriteBackCapture],
})
export class AsanaWriteBackCaptureModule {}
