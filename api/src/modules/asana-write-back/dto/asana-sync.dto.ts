import { ASANA_WRITE_BACK_STATUSES, type AsanaWriteBackStatus } from '@coretask/contracts';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsOptional, IsUUID } from 'class-validator';

const STATUSES = ASANA_WRITE_BACK_STATUSES;

export class UpdateAsanaSyncDto {
  @ApiPropertyOptional({
    description:
      'Send CoreTask’s changes to Asana. Switching on needs live sync from Asana on, and projects chosen (or all).',
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    description: 'Every project that came from Asana, rather than `projectIds`.',
  })
  @IsOptional()
  @IsBoolean()
  allProjects?: boolean;

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    description: 'The projects that send, when not all of them. Each must have come from Asana.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID('all', { each: true })
  projectIds?: string[];
}

export class AsanaSyncChangesQueryDto {
  @ApiPropertyOptional({
    enum: STATUSES,
    description:
      'Only changes in this state. Left out: those still to go, and those that need a look.',
  })
  @IsOptional()
  @IsIn(STATUSES)
  status?: AsanaWriteBackStatus;
}
