import type {
  AsanaSyncChange,
  AsanaSyncChangeStatus,
  AsanaSyncStatus,
  UpdateAsanaSyncInput,
} from '@coretask/types';
import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import {
  ActivityAction,
  ActivityEntity,
  AsanaWriteBackStatus,
  ImportSource,
  Prisma,
} from '@prisma/client';
import { Queue } from 'bullmq';

import { AppException } from '../../common/exceptions/app.exception';
import { AppConfigService } from '../../config/app-config.service';
import { PrismaService } from '../../database/prisma.service';
import { AsanaWriteBackJob, QueueName, type AsanaWriteBackJobData } from '../../jobs/queue-names';
import { ActivityLogsService } from '../activity-logs/activity-logs.service';

import { AsanaWriteBackLedger } from './asana-write-back.ledger';

/** How many changes the list shows at once. */
const CHANGE_PAGE = 100;

const CHANGE_INCLUDE = {
  task: { select: { id: true, title: true, project: { select: { id: true, name: true } } } },
  actor: { select: { id: true, name: true } },
} satisfies Prisma.AsanaWriteBackChangeInclude;
type ChangeRow = Prisma.AsanaWriteBackChangeGetPayload<{ include: typeof CHANGE_INCLUDE }>;

/**
 * Admin console › Apps › Asana sync: whether CoreTask's changes go back to
 * Asana, from which projects, and what happened to them.
 *
 * Off until a super admin switches it on. It needs live sync on as well:
 * sending compares with Asana's latest copy, and what Asana's rules do with a
 * change comes back by live sync.
 */
@Injectable()
export class AsanaSyncAdminService {
  private readonly logger = new Logger(AsanaSyncAdminService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly activity: ActivityLogsService,
    @InjectQueue(QueueName.ASANA_WRITE_BACK) private readonly queue: Queue,
    private readonly ledger: AsanaWriteBackLedger,
  ) {}

  async status(workspaceId: string): Promise<AsanaSyncStatus> {
    const [live, settings, projects, counts] = await Promise.all([
      this.prisma.asanaLiveSync.findUnique({ where: { workspaceId } }),
      this.prisma.asanaWriteBack.findUnique({
        where: { workspaceId },
        include: { enabledBy: { select: { id: true, name: true } } },
      }),
      this.importedProjects(workspaceId),
      this.prisma.asanaWriteBackChange.groupBy({
        by: ['status'],
        where: {
          workspaceId,
          status: {
            in: [
              AsanaWriteBackStatus.PENDING,
              AsanaWriteBackStatus.SENDING,
              AsanaWriteBackStatus.FAILED,
              AsanaWriteBackStatus.CONFLICT,
              AsanaWriteBackStatus.SKIPPED,
            ],
          },
        },
        _count: { _all: true },
      }),
    ]);
    const count = (...statuses: AsanaWriteBackStatus[]) =>
      counts
        .filter((row) => statuses.includes(row.status))
        .reduce((sum, row) => sum + row._count._all, 0);
    const today = new Date().toISOString().slice(0, 10);

    return {
      ...this.availability(projects.length),
      fromAsana: {
        enabled: live?.enabled ?? false,
        lastPolledAt: live?.lastPolledAt?.toISOString() ?? null,
        lastChangeAt: live?.lastChangeAt?.toISOString() ?? null,
        changesToday:
          live && live.countedOn?.toISOString().slice(0, 10) === today ? live.changesToday : 0,
        lastError: live?.lastError ?? null,
      },
      toAsana: {
        enabled: settings?.enabled ?? false,
        allProjects: settings?.allProjects ?? false,
        projectIds: settings?.projectIds ?? [],
        enabledBy: settings?.enabledBy ?? null,
        enabledAt: settings?.enabledAt?.toISOString() ?? null,
        lastSentAt: settings?.lastSentAt?.toISOString() ?? null,
        sentToday:
          settings && settings.countedOn?.toISOString().slice(0, 10) === today
            ? settings.sentToday
            : 0,
        lastError: settings?.lastError ?? null,
        lastErrorAt: settings?.lastErrorAt?.toISOString() ?? null,
        counts: {
          pending: count(AsanaWriteBackStatus.PENDING, AsanaWriteBackStatus.SENDING),
          failed: count(AsanaWriteBackStatus.FAILED),
          conflict: count(AsanaWriteBackStatus.CONFLICT),
          skipped: count(AsanaWriteBackStatus.SKIPPED),
        },
      },
      projects,
    };
  }

  /**
   * Switches sending on or off, or changes which projects send. Switching on
   * needs live sync on and at least one project; every change is recorded in
   * the workspace's audit log.
   */
  async update(
    workspaceId: string,
    userId: string,
    input: UpdateAsanaSyncInput,
  ): Promise<AsanaSyncStatus> {
    const projects = await this.importedProjects(workspaceId);
    const availability = this.availability(projects.length);
    if (!availability.available) throw AppException.badRequest('BAD_REQUEST', availability.reason!);

    const current = await this.prisma.asanaWriteBack.findUnique({ where: { workspaceId } });
    const known = new Set(projects.map((project) => project.id));
    const projectIds = input.projectIds ?? current?.projectIds ?? [];
    const outside = projectIds.filter((id) => !known.has(id));
    if (outside.length > 0) {
      throw AppException.badRequest(
        'VALIDATION_FAILED',
        'Only projects that came from Asana can send their changes back to it.',
        { projectIds: outside },
      );
    }
    const allProjects = input.allProjects ?? current?.allProjects ?? false;
    const enabled = input.enabled ?? current?.enabled ?? false;

    if (enabled) {
      const live = await this.prisma.asanaLiveSync.findUnique({ where: { workspaceId } });
      if (!live?.enabled) {
        throw AppException.badRequest(
          'BAD_REQUEST',
          'Switch on live sync from Asana first: sending compares with Asana’s latest copy, and what Asana’s rules do comes back by it.',
        );
      }
      if (!allProjects && projectIds.length === 0) {
        throw AppException.badRequest(
          'VALIDATION_FAILED',
          'Choose the projects that send their changes to Asana, or all of them.',
        );
      }
    }

    const switchedOn = enabled && !current?.enabled;
    const data = {
      enabled,
      allProjects,
      projectIds,
      ...(switchedOn ? { enabledById: userId, enabledAt: new Date() } : {}),
    };
    await this.prisma.asanaWriteBack.upsert({
      where: { workspaceId },
      create: { workspaceId, ...data },
      update: data,
    });
    // The API records some changes itself (archives, tags): it must not go on
    // reading the old setting from its cache for the next few seconds.
    this.ledger.forget(workspaceId);

    await this.activity.record({
      workspaceId,
      actorId: userId,
      action: ActivityAction.UPDATED,
      entity: ActivityEntity.WORKSPACE,
      entityId: workspaceId,
      summary: switchedOn
        ? 'Switched on sending changes to Asana'
        : !enabled && current?.enabled
          ? 'Switched off sending changes to Asana'
          : 'Changed which projects send their changes to Asana',
      metadata: {
        setting: 'asanaWriteBack',
        before: current
          ? {
              enabled: current.enabled,
              allProjects: current.allProjects,
              projectIds: current.projectIds,
            }
          : null,
        after: { enabled, allProjects, projectIds },
      },
    });
    this.logger.log(
      { workspaceId, userId, enabled, allProjects },
      'Asana write-back settings changed',
    );

    // Held while it was off: on their way now, after the conflict check.
    if (switchedOn) await this.queueWaiting(workspaceId);
    return this.status(workspaceId);
  }

  /** Changes by what became of them, newest first; those that need a look by default. */
  async changes(workspaceId: string, status?: AsanaSyncChangeStatus): Promise<AsanaSyncChange[]> {
    const rows = await this.prisma.asanaWriteBackChange.findMany({
      where: {
        workspaceId,
        status: status
          ? (status as AsanaWriteBackStatus)
          : {
              in: [
                AsanaWriteBackStatus.FAILED,
                AsanaWriteBackStatus.CONFLICT,
                AsanaWriteBackStatus.SKIPPED,
                AsanaWriteBackStatus.PENDING,
                AsanaWriteBackStatus.SENDING,
              ],
            },
      },
      orderBy: { createdAt: 'desc' },
      take: CHANGE_PAGE,
      include: CHANGE_INCLUDE,
    });
    return rows.map(toChangeDto);
  }

  /** A failed, conflicting or skipped change, sent again now. */
  async retry(workspaceId: string, changeId: string): Promise<AsanaSyncChange> {
    const change = await this.requireChange(workspaceId, changeId);
    if (
      change.status !== AsanaWriteBackStatus.FAILED &&
      change.status !== AsanaWriteBackStatus.CONFLICT &&
      change.status !== AsanaWriteBackStatus.SKIPPED
    ) {
      throw AppException.conflict(
        'RESOURCE_CONFLICT',
        'Only a change that did not go can be tried again.',
      );
    }
    const row = await this.prisma.asanaWriteBackChange.update({
      where: { id: change.id },
      data: {
        status: AsanaWriteBackStatus.PENDING,
        attempts: 0,
        nextAttemptAt: new Date(),
        reason: null,
        detail: Prisma.DbNull,
      },
      include: CHANGE_INCLUDE,
    });
    await this.queueSend(row.taskId, `retry-${row.id}-${Date.now()}`);
    return toChangeDto(row);
  }

  /** Put aside: it stays in CoreTask and is not sent. */
  async dismiss(workspaceId: string, changeId: string): Promise<AsanaSyncChange> {
    const change = await this.requireChange(workspaceId, changeId);
    if (
      change.status === AsanaWriteBackStatus.SENT ||
      change.status === AsanaWriteBackStatus.SENDING
    ) {
      throw AppException.conflict('RESOURCE_CONFLICT', 'This change has gone to Asana already.');
    }
    const row = await this.prisma.asanaWriteBackChange.update({
      where: { id: change.id },
      data: { status: AsanaWriteBackStatus.DISMISSED, sentAt: new Date() },
      include: CHANGE_INCLUDE,
    });
    return toChangeDto(row);
  }

  /**
   * Every change held while sending is off, put aside rather than sent when
   * it comes back on. The next sync then brings Asana's values in over them.
   */
  async discardPending(workspaceId: string): Promise<{ discarded: number }> {
    const { count } = await this.prisma.asanaWriteBackChange.updateMany({
      where: { workspaceId, status: AsanaWriteBackStatus.PENDING },
      data: {
        status: AsanaWriteBackStatus.DISMISSED,
        reason: 'Discarded while sending was off.',
        sentAt: new Date(),
      },
    });
    return { discarded: count };
  }

  private availability(imported: number): { available: boolean; reason: string | null } {
    if (!this.config.asana.enabled) {
      return {
        available: false,
        reason:
          'This server has no Asana token: ASANA_ACCESS_TOKEN and ASANA_WORKSPACE_ID are not set.',
      };
    }
    if (imported === 0) {
      return {
        available: false,
        reason:
          'Nothing in this workspace came from Asana. Syncing happens in the workspace that holds the import.',
      };
    }
    return { available: true, reason: null };
  }

  private async importedProjects(workspaceId: string) {
    const refs = await this.prisma.externalRef.findMany({
      where: { workspaceId, source: ImportSource.ASANA, entityType: 'project' },
      select: { entityId: true },
    });
    const projects = await this.prisma.project.findMany({
      where: { workspaceId, id: { in: refs.map((ref) => ref.entityId) } },
      select: { id: true, name: true, archivedAt: true },
      orderBy: { name: 'asc' },
    });
    return projects.map((project) => ({
      id: project.id,
      name: project.name,
      archived: project.archivedAt !== null,
    }));
  }

  private async requireChange(workspaceId: string, changeId: string) {
    const change = await this.prisma.asanaWriteBackChange.findFirst({
      where: { id: changeId, workspaceId },
    });
    if (!change) throw AppException.notFound('RESOURCE_NOT_FOUND', 'No such change.');
    return change;
  }

  private async queueWaiting(workspaceId: string): Promise<void> {
    const waiting = await this.prisma.asanaWriteBackChange.findMany({
      where: { workspaceId, status: AsanaWriteBackStatus.PENDING },
      distinct: ['taskId'],
      select: { taskId: true },
    });
    const at = Date.now();
    for (const row of waiting) await this.queueSend(row.taskId, `resume-${row.taskId}-${at}`);
  }

  private async queueSend(taskId: string, jobId: string): Promise<void> {
    const data: AsanaWriteBackJobData = { taskId };
    await this.queue.add(AsanaWriteBackJob.SEND, data, {
      jobId,
      attempts: 1,
      removeOnComplete: { age: 3_600, count: 500 },
      removeOnFail: { age: 86_400 },
    });
  }
}

function toChangeDto(row: ChangeRow): AsanaSyncChange {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    fields: row.fields,
    reason: row.reason,
    detail: (row.detail as AsanaSyncChange['detail']) ?? null,
    task: { id: row.task.id, title: row.task.title },
    project: row.task.project,
    actor: row.actor,
    attempts: row.attempts,
    createdAt: row.createdAt.toISOString(),
    sentAt: row.sentAt?.toISOString() ?? null,
    nextAttemptAt:
      row.status === AsanaWriteBackStatus.PENDING ? row.nextAttemptAt.toISOString() : null,
  };
}
