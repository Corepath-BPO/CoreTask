import { Module } from '@nestjs/common';

import { AsanaWriteBackLedger } from './asana-write-back.ledger';

/**
 * What write-back has on the go. A leaf the importer can import too, so one
 * ledger in the worker serves both the import and the sender.
 */
@Module({
  providers: [AsanaWriteBackLedger],
  exports: [AsanaWriteBackLedger],
})
export class AsanaWriteBackLedgerModule {}
