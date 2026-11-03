import { Module } from '@nestjs/common';

import { AsanaClientModule } from './asana.module';
import { AsanaWriteClient } from './asana-write.client';

/**
 * Asana's API for writing. Imported by the write-back sender's module alone,
 * in the worker; the API process and the importer never have it.
 */
@Module({
  imports: [AsanaClientModule],
  providers: [AsanaWriteClient],
  exports: [AsanaWriteClient],
})
export class AsanaWriteClientModule {}
