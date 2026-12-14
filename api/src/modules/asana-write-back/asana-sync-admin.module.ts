import { Module } from '@nestjs/common';

import { ActivityLogsModule } from '../activity-logs/activity-logs.module';
import { WorkspaceMembersModule } from '../workspace-members/workspace-members.module';

import { AsanaSyncAdminController } from './asana-sync-admin.controller';
import { AsanaSyncAdminService } from './asana-sync-admin.service';
import { AsanaWriteBackLedgerModule } from './asana-write-back-ledger.module';

/** Admin console › Apps › Asana sync, in the API. Sending happens in the worker. */
@Module({
  // The API's own ledger, so a saved setting reaches its capture at once.
  imports: [WorkspaceMembersModule, ActivityLogsModule, AsanaWriteBackLedgerModule],
  controllers: [AsanaSyncAdminController],
  providers: [AsanaSyncAdminService],
})
export class AsanaSyncAdminModule {}
