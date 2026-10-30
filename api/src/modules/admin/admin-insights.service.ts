import { ADMIN_INSIGHT_WEEKS, CLOSED_TASK_STATUSES } from '@coretask/contracts';
import type { AdminInsightWeek, AdminInsights } from '@coretask/types';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../../database/prisma.service';

const DAY_MS = 86_400_000;
const TOP = 10;

/** Tasks as Home and the task list count them: subtasks are part of their parent. */
const TOP_LEVEL = { parentTaskId: null, parentTicketId: null } as const;

/**
 * How the workspace is being used, week by week, for the console's Insights
 * tab: work created and finished, who is about, and how the rules are doing.
 * Weeks start on Monday, in UTC, which is how the database keeps time.
 */
@Injectable()
export class AdminInsightsService {
  constructor(private readonly prisma: PrismaService) {}

  async insights(workspaceId: string): Promise<AdminInsights> {
    const firstWeek = mondayUtc(new Date(Date.now() - (ADMIN_INSIGHT_WEEKS - 1) * 7 * DAY_MS));
    const since30 = new Date(Date.now() - 30 * DAY_MS);
    const today = new Date(new Date().toISOString().slice(0, 10));

    // In turn rather than all at once: each is an aggregate over the whole
    // workspace, and a burst of them is what the pool handles worst.
    const created = await this.weekly(Prisma.sql`
      SELECT date_trunc('week', "createdAt") AS week, count(*)::int AS n FROM tasks
      WHERE "workspaceId" = ${workspaceId}::uuid AND "parentTaskId" IS NULL
        AND "parentTicketId" IS NULL AND "createdAt" >= ${firstWeek}
      GROUP BY 1`);
    const completed = await this.weekly(Prisma.sql`
      SELECT date_trunc('week', "completedAt") AS week, count(*)::int AS n FROM tasks
      WHERE "workspaceId" = ${workspaceId}::uuid AND "parentTaskId" IS NULL
        AND "parentTicketId" IS NULL AND "completedAt" >= ${firstWeek}
      GROUP BY 1`);
    const active = await this.weekly(Prisma.sql`
      SELECT date_trunc('week', "createdAt") AS week, count(DISTINCT "actorId")::int AS n
      FROM activity_logs
      WHERE "workspaceId" = ${workspaceId}::uuid AND "actorId" IS NOT NULL
        AND "createdAt" >= ${firstWeek}
      GROUP BY 1`);
    const runs = await this.weekly(Prisma.sql`
      SELECT date_trunc('week', "startedAt") AS week, count(*)::int AS n,
        count(*) FILTER (WHERE status IN ('FAILED', 'PARTIALLY_FAILED'))::int AS failed
      FROM automation_executions
      WHERE "workspaceId" = ${workspaceId}::uuid AND "startedAt" >= ${firstWeek}
      GROUP BY 1`);

    const weeks: AdminInsightWeek[] = Array.from({ length: ADMIN_INSIGHT_WEEKS }, (_, index) => {
      const start = new Date(firstWeek.getTime() + index * 7 * DAY_MS);
      const key = start.toISOString().slice(0, 10);
      return {
        weekStart: key,
        tasksCreated: created.get(key)?.n ?? 0,
        tasksCompleted: completed.get(key)?.n ?? 0,
        activePeople: active.get(key)?.n ?? 0,
        automationRuns: runs.get(key)?.n ?? 0,
        automationFailures: runs.get(key)?.failed ?? 0,
      };
    });

    const open = {
      workspaceId,
      ...TOP_LEVEL,
      archivedAt: null,
      status: { notIn: [...CLOSED_TASK_STATUSES] },
    };
    const [doneByProject, madeByProject, openByProject, lateByProject, overdueOpen] =
      await this.prisma.$transaction([
        this.prisma.task.groupBy({
          by: ['projectId'],
          where: { workspaceId, ...TOP_LEVEL, completedAt: { gte: since30 } },
          _count: { _all: true },
          orderBy: { projectId: 'asc' },
        }),
        this.prisma.task.groupBy({
          by: ['projectId'],
          where: { workspaceId, ...TOP_LEVEL, createdAt: { gte: since30 } },
          _count: { _all: true },
          orderBy: { projectId: 'asc' },
        }),
        this.prisma.task.groupBy({
          by: ['projectId'],
          where: open,
          _count: { _all: true },
          orderBy: { projectId: 'asc' },
        }),
        this.prisma.task.groupBy({
          by: ['projectId'],
          where: { ...open, dueDate: { lt: today } },
          _count: { _all: true },
          orderBy: { projectId: 'asc' },
        }),
        this.prisma.task.count({ where: { ...open, dueDate: { lt: today } } }),
      ]);

    // A batched transaction types `_count` loosely; each query asked for `_all`.
    const tally = (rows: { projectId: string | null; _count?: unknown }[]) =>
      new Map(rows.map((row) => [row.projectId, (row._count as { _all: number })._all]));
    const done = tally(doneByProject);
    const made = tally(madeByProject);
    const openCount = tally(openByProject);
    const late = tally(lateByProject);

    const projectIds = [...new Set([...done.keys(), ...openCount.keys()])].filter(
      (id): id is string => id !== null,
    );
    const projectRows = await this.prisma.project.findMany({
      where: { id: { in: projectIds }, workspaceId, archivedAt: null },
      select: { id: true, name: true, color: true },
    });
    const projects = projectRows
      .map((project) => ({
        ...project,
        completed: done.get(project.id) ?? 0,
        created: made.get(project.id) ?? 0,
        open: openCount.get(project.id) ?? 0,
        overdue: late.get(project.id) ?? 0,
      }))
      .sort((a, b) => b.completed - a.completed || b.open - a.open || a.name.localeCompare(b.name))
      .slice(0, TOP);

    const [actions, finished] = await this.prisma.$transaction([
      this.prisma.activityLog.groupBy({
        by: ['actorId'],
        where: { workspaceId, actorId: { not: null }, createdAt: { gte: since30 } },
        _count: { _all: true },
        orderBy: { _count: { actorId: 'desc' } },
        take: TOP,
      }),
      this.prisma.task.groupBy({
        by: ['assigneeId'],
        where: {
          workspaceId,
          ...TOP_LEVEL,
          assigneeId: { not: null },
          completedAt: { gte: since30 },
        },
        _count: { _all: true },
        orderBy: { assigneeId: 'asc' },
      }),
    ]);
    const finishedBy = new Map(
      finished.map((row) => [row.assigneeId, (row._count as { _all: number })._all]),
    );
    const people = await this.prisma.user.findMany({
      where: {
        id: { in: actions.flatMap((row) => (row.actorId ? [row.actorId] : [])) },
        isServiceAccount: false,
      },
      select: { id: true, name: true, avatarUrl: true },
    });
    const personById = new Map(people.map((person) => [person.id, person]));

    return {
      weeks,
      projects,
      people: actions.flatMap((row) => {
        const person = row.actorId ? personById.get(row.actorId) : undefined;
        if (!person) return [];
        const counted = row._count as { _all: number };
        return [{ ...person, actions: counted._all, completed: finishedBy.get(person.id) ?? 0 }];
      }),
      overdueOpen,
    };
  }

  /** One weekly aggregate, keyed by the week's Monday as a calendar date. */
  private async weekly(query: Prisma.Sql): Promise<Map<string, { n: number; failed?: number }>> {
    const rows = await this.prisma.$queryRaw<{ week: Date; n: number; failed?: number }[]>(query);
    return new Map(
      rows.map((row) => [row.week.toISOString().slice(0, 10), { n: row.n, failed: row.failed }]),
    );
  }
}

/** The Monday, 00:00 UTC, of the week `date` falls in. */
function mondayUtc(date: Date): Date {
  const day = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const sinceMonday = (day.getUTCDay() + 6) % 7;
  return new Date(day.getTime() - sinceMonday * DAY_MS);
}
