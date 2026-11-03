import { WorkspaceRole } from '@coretask/contracts';
import type { AsanaSyncChange, AsanaSyncStatus } from '@coretask/types';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';

import { ApiErrorResponseDoc } from '../../common/decorators/api-envelope.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { SessionOnly } from '../../common/decorators/session-only.decorator';
import { RequireWorkspaceRole } from '../../common/decorators/workspace.decorator';
import { WorkspaceMemberGuard } from '../workspace-members/workspace-member.guard';

import { AsanaSyncAdminService } from './asana-sync-admin.service';
import { AsanaSyncChangesQueryDto, UpdateAsanaSyncDto } from './dto/asana-sync.dto';

/**
 * Admin console › Apps › Asana sync. The admin console's gate, on the class:
 * a super admin's own session, never an API key or an OAuth app.
 */
@ApiTags('Admin console')
@ApiBearerAuth()
@Controller('workspaces/:workspaceId/admin/asana-sync')
@UseGuards(WorkspaceMemberGuard)
@RequireWorkspaceRole(WorkspaceRole.SUPER_ADMIN)
@SessionOnly()
@ApiParam({ name: 'workspaceId', format: 'uuid' })
@ApiErrorResponseDoc(401, 'Missing or invalid access token')
@ApiErrorResponseDoc(403, 'Not a super admin of this workspace, or the caller is an API key')
export class AsanaSyncAdminController {
  constructor(private readonly asanaSync: AsanaSyncAdminService) {}

  @Get()
  @ApiOperation({
    summary: 'Syncing with Asana, both ways',
    description:
      'Live sync from Asana, and whether CoreTask’s changes go back to it: from which projects, when it last sent, and how many changes wait or need a look.',
  })
  status(@Param('workspaceId', ParseUUIDPipe) workspaceId: string): Promise<AsanaSyncStatus> {
    return this.asanaSync.status(workspaceId);
  }

  @Patch()
  @ApiOperation({
    summary: 'Switch sending to Asana on or off, or choose its projects',
    description:
      'Off by default. Switching on needs live sync from Asana on. While a project sends, CoreTask’s rules there stand down: Asana’s rules react to the change instead. Recorded in the audit log.',
  })
  @ApiErrorResponseDoc(
    400,
    'Live sync is off, no project is chosen, or a project did not come from Asana',
  )
  update(
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @CurrentUser('id') userId: string,
    @Body() dto: UpdateAsanaSyncDto,
  ): Promise<AsanaSyncStatus> {
    return this.asanaSync.update(workspaceId, userId, dto);
  }

  @Get('changes')
  @ApiOperation({
    summary: 'Changes on their way to Asana, or that need a look',
    description: 'Newest first, at most 100: waiting, failed, conflicting and skipped by default.',
  })
  changes(
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Query() query: AsanaSyncChangesQueryDto,
  ): Promise<AsanaSyncChange[]> {
    return this.asanaSync.changes(workspaceId, query.status);
  }

  @Post('changes/discard-pending')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Put aside every change held while sending was off',
    description: 'They are not sent; the next sync brings Asana’s values in over them.',
  })
  discardPending(
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
  ): Promise<{ discarded: number }> {
    return this.asanaSync.discardPending(workspaceId);
  }

  @Post('changes/:changeId/retry')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Send a failed, conflicting or skipped change again' })
  @ApiErrorResponseDoc(409, 'The change is waiting or has gone already')
  retry(
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('changeId', ParseUUIDPipe) changeId: string,
  ): Promise<AsanaSyncChange> {
    return this.asanaSync.retry(workspaceId, changeId);
  }

  @Post('changes/:changeId/dismiss')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Put a change aside: it stays in CoreTask and is not sent' })
  @ApiErrorResponseDoc(409, 'The change has gone to Asana already')
  dismiss(
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('changeId', ParseUUIDPipe) changeId: string,
  ): Promise<AsanaSyncChange> {
    return this.asanaSync.dismiss(workspaceId, changeId);
  }
}
