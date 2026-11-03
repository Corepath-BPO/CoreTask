import {
  ADMIN_AUDIT_ENTITIES,
  ADMIN_AUDIT_EXPORT_LIMIT,
  ADMIN_AUDIT_PAGE_LIMIT,
  ADMIN_AUDIT_PROJECT_ACTIONS,
  ADMIN_SIGN_IN_LIMIT,
  ActivityEntity,
  AdminAuditCategory,
  type SignInMethod,
} from '@coretask/contracts';
import type { AdminAuditEntry, AdminAuditPage, AdminSignIn } from '@coretask/types';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../../database/prisma.service';
import { toCsv } from '../project-export/csv';

import type { AuditFilterDto, AuditPageQueryDto } from './dto/audit-query.dto';

const ENTRY_INCLUDE = {
  actor: { select: { id: true, name: true, email: true, avatarUrl: true, isServiceAccount: true } },
  project: { select: { id: true, name: true } },
} as const;

type AuditRow = Prisma.ActivityLogGetPayload<{ include: typeof ENTRY_INCLUDE }>;

/** Lines whose entity id is a person's. */
const SUBJECT_ENTITIES = new Set<ActivityEntity>([
  ActivityEntity.WORKSPACE_MEMBER,
  ActivityEntity.USER,
]);

/**
 * The admin console's audit log and sign-in history.
 *
 * The log is the activity trail every module already writes, read whole: a
 * super admin sees every project, private ones included, so there is no
 * visibility filter here, only the console's own category and filters.
 */
@Injectable()
export class AdminAuditService {
  constructor(private readonly prisma: PrismaService) {}

  /** Newest first, paged by id, which is time-ordered. */
  async page(workspaceId: string, query: AuditPageQueryDto): Promise<AdminAuditPage> {
    const limit = Math.min(query.limit ?? ADMIN_AUDIT_PAGE_LIMIT, ADMIN_AUDIT_PAGE_LIMIT);
    const rows = await this.prisma.activityLog.findMany({
      where: {
        ...this.where(workspaceId, query),
        ...(query.before ? { id: { lt: query.before } } : {}),
      },
      orderBy: { id: 'desc' },
      take: limit + 1,
      include: ENTRY_INCLUDE,
    });

    const page = rows.slice(0, limit);
    const subjects = await this.subjectsOf(page);
    const items = page.map((row) => toEntry(row, subjects.get(row.entityId) ?? null));
    return {
      items,
      nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null,
    };
  }

  /**
   * The same lines as a CSV file, newest first, up to the export limit. The
   * metadata goes in as JSON so nothing recorded is lost to the flattening.
   */
  async csv(
    workspaceId: string,
    filter: AuditFilterDto,
  ): Promise<{ filename: string; body: string; truncated: boolean }> {
    const rows = await this.prisma.activityLog.findMany({
      where: this.where(workspaceId, filter),
      orderBy: { id: 'desc' },
      take: ADMIN_AUDIT_EXPORT_LIMIT + 1,
      include: ENTRY_INCLUDE,
    });
    const truncated = rows.length > ADMIN_AUDIT_EXPORT_LIMIT;
    const kept = rows.slice(0, ADMIN_AUDIT_EXPORT_LIMIT);
    const subjects = await this.subjectsOf(kept);

    const body = toCsv([
      [
        'Time',
        'Actor',
        'Actor e-mail',
        'Action',
        'Entity',
        'Entity ID',
        'About',
        'Project',
        'Summary',
        'Details',
      ],
      ...kept.map((row) => [
        { raw: row.createdAt.toISOString() },
        row.actor?.name ?? 'CoreTask',
        row.actor?.email ?? null,
        row.action,
        row.entity,
        { raw: row.entityId },
        subjects.get(row.entityId)?.name ?? null,
        row.project?.name ?? null,
        row.summary,
        row.metadata === null ? null : JSON.stringify(row.metadata),
      ]),
    ]);

    const day = new Date().toISOString().slice(0, 10);
    return { filename: `audit-log-${day}.csv`, body, truncated };
  }

  /**
   * The latest sign-ins by the workspace's people: one row per session, with
   * how it began and when it was last refreshed. Every refresh writes a row
   * of the session's family, so the newest row of each family is its state.
   */
  async signIns(workspaceId: string): Promise<AdminSignIn[]> {
    const rows = await this.prisma.$queryRaw<
      {
        sessionId: string;
        userId: string;
        method: SignInMethod;
        sessionStartedAt: Date;
        lastSeenAt: Date;
        ipAddress: string | null;
        userAgent: string | null;
        revokedAt: Date | null;
        expiresAt: Date;
      }[]
    >`
      SELECT * FROM (
        SELECT DISTINCT ON (t."sessionId")
          t."sessionId", t."userId", t."method", t."sessionStartedAt",
          t."createdAt" AS "lastSeenAt", t."ipAddress", t."userAgent",
          t."revokedAt", t."expiresAt"
        FROM refresh_tokens t
        JOIN workspace_members m ON m."userId" = t."userId" AND m."workspaceId" = ${workspaceId}::uuid
        JOIN users u ON u.id = t."userId" AND NOT u."isServiceAccount"
        ORDER BY t."sessionId", t."createdAt" DESC
      ) sessions
      ORDER BY "sessionStartedAt" DESC, "sessionId" DESC
      LIMIT ${ADMIN_SIGN_IN_LIMIT}
    `;
    if (rows.length === 0) return [];

    const users = await this.prisma.user.findMany({
      where: { id: { in: [...new Set(rows.map((row) => row.userId))] } },
      select: { id: true, name: true, email: true, avatarUrl: true },
    });
    const byId = new Map(users.map((user) => [user.id, user]));
    const now = new Date();

    return rows.flatMap((row) => {
      const user = byId.get(row.userId);
      if (!user) return [];
      return [
        {
          sessionId: row.sessionId,
          user,
          method: row.method,
          startedAt: row.sessionStartedAt.toISOString(),
          lastSeenAt: row.lastSeenAt.toISOString(),
          ipAddress: row.ipAddress,
          userAgent: row.userAgent,
          active: row.revokedAt === null && row.expiresAt > now,
        },
      ];
    });
  }

  /**
   * Whom the membership and account lines are about. Their entity id is the
   * person's user id ("changed a member's role" says whose only here); an
   * invitation's is the invitation's own, matches nobody, and stays unnamed,
   * its summary already giving the address.
   */
  private async subjectsOf(
    rows: readonly AuditRow[],
  ): Promise<Map<string, { id: string; name: string }>> {
    const ids = [
      ...new Set(rows.filter((row) => SUBJECT_ENTITIES.has(row.entity)).map((row) => row.entityId)),
    ];
    if (ids.length === 0) return new Map();
    const users = await this.prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true },
    });
    return new Map(users.map((user) => [user.id, user]));
  }

  private where(workspaceId: string, filter: AuditFilterDto): Prisma.ActivityLogWhereInput {
    const category = filter.category ?? AdminAuditCategory.ADMIN;
    return {
      workspaceId,
      ...(category === AdminAuditCategory.ADMIN && {
        OR: [
          { entity: { in: [...ADMIN_AUDIT_ENTITIES] } },
          {
            entity: ActivityEntity.PROJECT,
            action: { in: [...ADMIN_AUDIT_PROJECT_ACTIONS] },
          },
        ],
      }),
      ...(filter.actorId && { actorId: filter.actorId }),
      ...(filter.action && { action: filter.action }),
      ...(filter.entity && { entity: filter.entity }),
      ...((filter.from || filter.to) && {
        createdAt: {
          ...(filter.from && { gte: new Date(filter.from) }),
          ...(filter.to && { lt: new Date(filter.to) }),
        },
      }),
    };
  }
}

function toEntry(row: AuditRow, subject: { id: string; name: string } | null): AdminAuditEntry {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    action: row.action,
    entity: row.entity,
    entityId: row.entityId,
    summary: row.summary,
    metadata: (row.metadata as Record<string, unknown> | null) ?? null,
    actor: row.actor,
    project: row.project,
    subject,
    createdAt: row.createdAt.toISOString(),
  };
}
