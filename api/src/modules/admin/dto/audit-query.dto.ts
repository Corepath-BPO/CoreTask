import {
  ACTIVITY_ACTIONS,
  ACTIVITY_ENTITIES,
  ADMIN_AUDIT_CATEGORIES,
  ADMIN_AUDIT_PAGE_LIMIT,
  ActivityAction,
  ActivityEntity,
  AdminAuditCategory,
} from '@coretask/contracts';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDateString, IsEnum, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';

/** The audit log's filters, shared by the page and the CSV export. */
export class AuditFilterDto {
  @ApiPropertyOptional({
    enum: ADMIN_AUDIT_CATEGORIES,
    default: AdminAuditCategory.ADMIN,
    description:
      'ADMIN: people, teams, keys, webhooks, settings and project membership. ALL: every line.',
  })
  @IsOptional()
  @IsEnum(AdminAuditCategory)
  category?: AdminAuditCategory;

  @ApiPropertyOptional({ format: 'uuid', description: 'Only lines this person caused.' })
  @IsOptional()
  @IsUUID()
  actorId?: string;

  @ApiPropertyOptional({ enum: ACTIVITY_ACTIONS })
  @IsOptional()
  @IsEnum(ActivityAction)
  action?: ActivityAction;

  @ApiPropertyOptional({ enum: ACTIVITY_ENTITIES })
  @IsOptional()
  @IsEnum(ActivityEntity)
  entity?: ActivityEntity;

  @ApiPropertyOptional({ format: 'date-time', description: 'From this instant, inclusive.' })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({ format: 'date-time', description: 'Before this instant.' })
  @IsOptional()
  @IsDateString()
  to?: string;
}

export class AuditPageQueryDto extends AuditFilterDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'The `nextCursor` of the previous page.' })
  @IsOptional()
  @IsUUID()
  before?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: ADMIN_AUDIT_PAGE_LIMIT })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(ADMIN_AUDIT_PAGE_LIMIT)
  limit?: number;
}
