import { WorkspaceRole } from '@coretask/contracts';
import type {
  AcceptInvitationResult,
  MemberAwaitingSignIn,
  ResendInvitesResult,
  WorkspaceInvitation,
  WorkspaceInvitationPreview,
} from '@coretask/types';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';

import {
  ApiEnvelopeResponse,
  ApiErrorResponseDoc,
} from '../../common/decorators/api-envelope.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import {
  AllowUnverifiedEmail,
  RequireVerifiedEmail,
} from '../../common/decorators/email-verification.decorator';
import { SessionOnly } from '../../common/decorators/session-only.decorator';
import {
  CurrentWorkspace,
  RequireWorkspaceRole,
} from '../../common/decorators/workspace.decorator';
import { WorkspaceMemberGuard } from '../workspace-members/workspace-member.guard';

import {
  AcceptInvitationResultDto,
  MemberAwaitingSignInDto,
  ResendInvitesResultDto,
  WorkspaceInvitationDto,
  WorkspaceInvitationPreviewDto,
} from './dto/invitation-response.dto';
import { CreateInvitationDto, ResendInvitesDto } from './dto/invitation.dto';
import { InvitationsService } from './invitations.service';

/**
 * Managing who has been invited is workspace administration, so it sits behind
 * the workspace guard at ADMIN and above. Inviting someone is how membership —
 * and therefore access to everything in the workspace — is granted.
 */
@ApiTags('Invitations')
@ApiBearerAuth()
@Controller('workspaces/:workspaceId/invitations')
@UseGuards(WorkspaceMemberGuard)
@SessionOnly()
@ApiParam({ name: 'workspaceId', format: 'uuid' })
@ApiErrorResponseDoc(401, 'Missing or invalid access token')
@ApiErrorResponseDoc(403, 'Not an administrator of this workspace')
export class WorkspaceInvitationsController {
  constructor(private readonly invitations: InvitationsService) {}

  @Get()
  @RequireWorkspaceRole(WorkspaceRole.ADMIN)
  @ApiOperation({
    summary: 'List outstanding invitations',
    description: 'Pending only — accepted and revoked offers drop out.',
  })
  @ApiEnvelopeResponse(WorkspaceInvitationDto, { isArray: true })
  list(@Param('workspaceId', ParseUUIDPipe) workspaceId: string): Promise<WorkspaceInvitation[]> {
    return this.invitations.list(workspaceId);
  }

  @Post()
  @RequireVerifiedEmail()
  @RequireWorkspaceRole(WorkspaceRole.ADMIN)
  @ApiOperation({
    summary: 'Invite someone by e-mail',
    description:
      'Re-inviting an address refreshes the existing offer with a new token, so there is never more than one live link per person. The role may not exceed the inviter’s own, and can never be OWNER.',
  })
  @ApiEnvelopeResponse(WorkspaceInvitationDto, { status: 201 })
  @ApiErrorResponseDoc(400, 'Too many invitations already outstanding')
  @ApiErrorResponseDoc(403, 'Attempted to grant a role above your own')
  @ApiErrorResponseDoc(409, 'That person is already a member')
  @ApiErrorResponseDoc(422, 'Validation failed')
  invite(
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @CurrentUser('id') userId: string,
    @CurrentWorkspace('role') role: string,
    @Body() dto: CreateInvitationDto,
  ): Promise<WorkspaceInvitation> {
    return this.invitations.invite(workspaceId, userId, role as WorkspaceRole, dto);
  }

  @Get('awaiting-sign-in')
  @RequireWorkspaceRole(WorkspaceRole.ADMIN)
  @ApiOperation({
    summary: 'Members who have never signed in',
    description:
      'Accounts made for people — by the Asana import, say — that nobody has signed in to: no password, no SSO sign-in, never a session. Deactivated members are left out.',
  })
  @ApiEnvelopeResponse(MemberAwaitingSignInDto, { isArray: true })
  awaitingSignIn(
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
  ): Promise<MemberAwaitingSignIn[]> {
    return this.invitations.awaitingSignIn(workspaceId);
  }

  @Post('resend')
  @RequireVerifiedEmail()
  @RequireWorkspaceRole(WorkspaceRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Send invitations again',
    description:
      'A pending invitation gets its e-mail again with a new link, which ends the old one. A member who has never signed in gets a link to choose a password. Anyone who has signed in since, was sent something under a minute ago, is no longer pending, or was invited at a role above the caller’s own is skipped, not failed.',
  })
  @ApiEnvelopeResponse(ResendInvitesResultDto)
  @ApiErrorResponseDoc(400, 'Nobody named, or too many at once')
  @ApiErrorResponseDoc(422, 'Validation failed')
  resend(
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @CurrentUser('id') userId: string,
    @CurrentWorkspace('role') role: string,
    @Body() dto: ResendInvitesDto,
  ): Promise<ResendInvitesResult> {
    return this.invitations.resend(workspaceId, userId, role as WorkspaceRole, dto);
  }

  @Delete(':invitationId')
  @RequireWorkspaceRole(WorkspaceRole.ADMIN)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Revoke an invitation',
    description: 'The link stops working immediately.',
  })
  @ApiParam({ name: 'invitationId', format: 'uuid' })
  @ApiErrorResponseDoc(404, 'No such pending invitation in this workspace')
  revoke(
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('invitationId', ParseUUIDPipe) invitationId: string,
    @CurrentUser('id') userId: string,
  ): Promise<void> {
    return this.invitations.revoke(workspaceId, userId, invitationId);
  }
}

/**
 * Redeeming an invitation cannot live under `/workspaces/:workspaceId`: the
 * holder is not a member yet, so `WorkspaceMemberGuard` would turn them away
 * from the very route that would make them one. The token names the workspace.
 *
 * The preview is `@Public()` because the usual recipient has no account at all —
 * the page has to be able to say which workspace they are being invited to
 * before offering them a sign-in. Accepting still requires a session.
 */
@ApiTags('Invitations')
@Controller('invitations')
export class InvitationsController {
  constructor(private readonly invitations: InvitationsService) {}

  @Public()
  @Get(':token')
  @ApiOperation({
    summary: 'Look up an invitation by token',
    description:
      'Returns only what the accept page needs. Unknown, revoked, spent and expired tokens are all reported the same way, so the endpoint cannot be used to probe for links.',
  })
  @ApiParam({ name: 'token', description: 'The opaque value from the e-mail link.' })
  @ApiEnvelopeResponse(WorkspaceInvitationPreviewDto)
  @ApiErrorResponseDoc(404, 'The invitation is unknown, revoked, already used, or expired')
  preview(@Param('token') token: string): Promise<WorkspaceInvitationPreview> {
    return this.invitations.preview(token);
  }

  // Open past the confirmation deadline: following the mailed link is itself
  // the proof, and it is how an invited person with a new account gets in.
  @Post(':token/accept')
  @AllowUnverifiedEmail()
  @SessionOnly()
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Accept an invitation',
    description:
      'Joins the signed-in account to the workspace. The account’s e-mail must match the address the invitation was sent to.',
  })
  @ApiParam({ name: 'token' })
  @ApiEnvelopeResponse(AcceptInvitationResultDto)
  @ApiErrorResponseDoc(401, 'Missing or invalid access token')
  @ApiErrorResponseDoc(403, 'Signed in as a different e-mail address')
  @ApiErrorResponseDoc(404, 'The invitation is unknown, revoked, already used, or expired')
  accept(
    @Param('token') token: string,
    @CurrentUser('id') userId: string,
  ): Promise<AcceptInvitationResult> {
    return this.invitations.accept(token, userId);
  }
}
