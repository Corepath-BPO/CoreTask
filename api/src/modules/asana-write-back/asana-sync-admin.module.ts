import { Module } from '@nestjs/common';

import { ActivityLogsModule } from '../activity-logs/activity-logs.module';
import { WorkspaceMembersModule } from '../workspace-members/workspace-members.module';

import { AsanaSyncAdminController } from './asana-sync-admin.controller';
import { AsanaSyncAdminService } from './asana-sync-admin.service';

/** Admin console › Apps › Asana sync, in the API. Sending happens in the worker. */
@Module({
  imports: [WorkspaceMembersModule, ActivityLogsModule],
  controllers: [AsanaSyncAdminController],
  providers: [AsanaSyncAdminService],
})
export class AsanaSyncAdminModule {}
