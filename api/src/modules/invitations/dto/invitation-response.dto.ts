import { PROJECT_MEMBER_ROLES, WORKSPACE_ROLES } from '@coretask/contracts';
import { ApiProperty } from '@nestjs/swagger';

/** A member who has never signed in, as the Members page lists them. */
export class MemberAwaitingSignInDto {
  @ApiProperty({ format: 'uuid' })
  memberId!: string;

  @ApiProperty({
    format: 'date-time',
    nullable: true,
    description: 'When the newest unused set-up or reset link went to them; null when none has.',
  })
  lastSentAt!: string | null;
}

export class ResendInvitesResultDto {
  @ApiProperty({ example: 3, description: 'How many e-mails went out.' })
  sent!: number;

  @ApiProperty({
    example: 1,
    description:
      'How many got nothing: signed in since, sent one under a minute ago, no longer pending, or at a role the sender may not grant.',
  })
  skipped!: number;
}

export class InvitationInviterDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'Demo Owner' })
  name!: string;

  @ApiProperty({ example: 'demo@coretask.dev' })
  email!: string;

  @ApiProperty({ nullable: true, example: null })
  avatarUrl!: string | null;
}

export class InvitationTeamDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'Platform' })
  name!: string;

  @ApiProperty({ example: '#6366F1' })
  color!: string;
}

export class InvitationProjectDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'Website relaunch' })
  name!: string;

  @ApiProperty({ enum: PROJECT_MEMBER_ROLES, example: 'EDITOR' })
  role!: string;
}

/** Note the absence of a token: it exists in the e-mail link and nowhere else. */
export class WorkspaceInvitationDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  workspaceId!: string;

  @ApiProperty({ example: 'ada@example.com' })
  email!: string;

  @ApiProperty({ enum: WORKSPACE_ROLES, example: 'MEMBER' })
  role!: string;

  @ApiProperty({ type: InvitationInviterDto, nullable: true })
  invitedBy!: InvitationInviterDto | null;

  @ApiProperty({
    type: InvitationTeamDto,
    nullable: true,
    description: 'Team they join on acceptance, if the invitation named one.',
  })
  team!: InvitationTeamDto | null;

  @ApiProperty({
    type: InvitationProjectDto,
    nullable: true,
    description: "Project they join on acceptance, from a project's Share dialog.",
  })
  project!: InvitationProjectDto | null;

  @ApiProperty({ format: 'date-time' })
  expiresAt!: string;

  @ApiProperty({ example: false, description: 'Decided by the server, not the client clock.' })
  expired!: boolean;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;
}

export class WorkspaceInvitationPreviewDto {
  @ApiProperty({ example: 'CoreTask Demo' })
  workspaceName!: string;

  @ApiProperty({
    example: 'ada@example.com',
    description: 'The accepting account must sign in with this address.',
  })
  email!: string;

  @ApiProperty({ enum: WORKSPACE_ROLES, example: 'MEMBER' })
  role!: string;

  @ApiProperty({ nullable: true, example: 'Demo Owner' })
  invitedByName!: string | null;

  @ApiProperty({
    nullable: true,
    example: 'Platform',
    description: 'Name only — nothing about the team’s people is exposed here.',
  })
  teamName!: string | null;

  @ApiProperty({ nullable: true, example: 'Website relaunch', description: 'Name only.' })
  projectName!: string | null;

  @ApiProperty({ format: 'date-time' })
  expiresAt!: string;
}

export class AcceptInvitationResultDto {
  @ApiProperty({ format: 'uuid' })
  workspaceId!: string;

  @ApiProperty({ example: 'coretask-demo' })
  workspaceSlug!: string;

  @ApiProperty({ enum: WORKSPACE_ROLES, example: 'MEMBER' })
  role!: string;

  @ApiProperty({
    format: 'uuid',
    nullable: true,
    description: 'The project they were added to, when the invitation named one.',
  })
  projectId!: string | null;
}
