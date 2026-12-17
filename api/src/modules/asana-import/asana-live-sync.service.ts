import { ServerEvent, WorkItemType } from '@coretask/contracts';
import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { ImportRunStatus, ImportSource, type AsanaLiveSync } from '@prisma/client';
import type { Queue } from 'bullmq';

import { AppConfigService } from '../../config/app-config.service';
import { PrismaService } from '../../database/prisma.service';
import { AsanaApiClient, AsanaApiError } from '../../integrations/asana/asana-api.client';
import type { AsanaEvent } from '../../integrations/asana/asana.types';
import { StorageService } from '../../integrations/storage/storage.service';
import {
  ImportJob,
  QueueName,
  type ImportJobData,
  type LiveSyncJobData,
} from '../../jobs/queue-names';
import { RealtimeRelayPublisher } from '../../websocket/realtime-relay.publisher';
import { AsanaWriteBackLedger } from '../asana-write-back/asana-write-back.ledger';

import {
  AsanaImportRun,
  pool,
  readableError,
  type BesideRun,
  type CatchUpResult,
  type DefinitionChanges,
  type LiveChange,
} from './asana-import-run';
import { addWork, emptyWork, type LiveWork } from './asana-live-events';
import { AsanaWebhooksService } from './asana-webhooks.service';

/** A run that has written nothing for this long has lost its worker. */
const STALE_RUN_MS = 15 * 60_000;
/** Event pages read per stream in one tick; Asana sends 100 to a page. */
const MAX_PAGES = 20;
/** How often each workspace's Asana webhooks are checked against Asana's own list. */
const WEBHOOK_CHECK_MS = 5 * 60_000;
/** Past this many changes in one project, one "the list changed" instead of one per task. */
const ANNOUNCE_EACH_UP_TO = 25;
/**
 * How far back the nightly catch-up reads: a day, and an hour more, so two
 * nights overlap and nothing between them is missed.
 */
const NIGHTLY_WINDOW_MS = 25 * 3_600_000;

/** How often a full run's live sync looks for a project a webhook said changed. */
const BESIDE_POLL_MS = 2_000;

interface Prepared {
  run: AsanaImportRun;
  /** When it read the refs; a full run that finished later changed them. */
  at: Date;
}

/**
 * Live sync from Asana: every tick, each imported project's Asana event
 * stream is read from where the last tick left it, and the tasks the events
 * name are read again and written the way a full run writes them.
 *
 * It runs on the import queue, one job at a time, so a tick never overlaps a
 * full run: a tick waits for a run, and a run for a tick. A full run takes
 * most of an hour, though, and what Asana's rules do with a change made here
 * comes back only by live sync. So a run brings its own (`beside`): the same
 * rounds, through the run's own refs, for as long as it writes tasks.
 *
 * Where Asana can reach this API, each project also has a webhook, and a
 * delivery queues a tick for that project alone, at once: the change is here
 * in a second or two instead of at the next tick. A webhook only says when
 * to read; what changed still comes from the event stream, so a lost
 * delivery costs nothing but the wait.
 *
 * Asana's events are at-most-once and a stream's token lapses after 24
 * hours, so a catch-up backs it up: when live sync is switched on, whenever a
 * token has lapsed, and nightly. It reads only what Asana changed since the
 * time it starts from (`AsanaImportRun.catchUp`), after the streams have
 * their new tokens, so nothing that changes meanwhile is lost. Nothing is
 * read again from the start unless someone asks for a full Sync again.
 *
 * Like the import, it writes straight to the database: Asana's own rules have
 * already run on these changes, so none of CoreTask's fire, and nobody is
 * notified. Open boards are told, through the realtime relay.
 */
@Injectable()
export class AsanaLiveSyncService {
  private readonly logger = new Logger(AsanaLiveSyncService.name);
  private readonly prepared = new Map<string, Prepared>();
  /** When each workspace's fields, tags and projects were last looked at. */
  private readonly definitionsAt = new Map<string, number>();
  /** When each workspace's webhooks were last checked. */
  private readonly webhooksAt = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly asana: AsanaApiClient,
    private readonly storage: StorageService,
    private readonly relay: RealtimeRelayPublisher,
    @InjectQueue(QueueName.IMPORT) private readonly queue: Queue,
    @Optional() private readonly writeBack?: AsanaWriteBackLedger,
    @Optional() private readonly webhooks?: AsanaWebhooksService,
  ) {}

  /**
   * One tick. With no `only`, every workspace and every project; with it (a
   * webhook's nudge), that workspace and just the projects named.
   */
  async tick(only: LiveSyncJobData = {}): Promise<{ workspaces: number; changes: number }> {
    if (!this.config.asana.enabled) return { workspaces: 0, changes: 0 };

    const syncs = await this.prisma.asanaLiveSync.findMany({
      where: { enabled: true, ...(only.workspaceId ? { workspaceId: only.workspaceId } : {}) },
    });
    const projects = only.projectGids?.length ? new Set(only.projectGids) : null;
    let changes = 0;
    for (const sync of syncs) {
      try {
        changes += await this.syncWorkspace(sync, projects);
      } catch (error) {
        this.logger.error({ err: error, workspaceId: sync.workspaceId }, 'Asana live sync failed');
        await this.prisma.asanaLiveSync.update({
          where: { workspaceId: sync.workspaceId },
          data: { lastPolledAt: new Date(), lastError: clipError(readableError(error)) },
        });
      }
    }
    return { workspaces: syncs.length, changes };
  }

  /**
   * Nightly: every workspace live syncing catches up on its next tick, over
   * the last day, for anything Asana's events dropped. Only what changed in
   * that day is read.
   */
  async requestNightlyCatchUps(): Promise<number> {
    const syncs = await this.prisma.asanaLiveSync.findMany({
      where: { enabled: true },
      select: { workspaceId: true, catchUpFrom: true },
    });
    const from = new Date(Date.now() - NIGHTLY_WINDOW_MS);
    for (const sync of syncs) {
      await this.prisma.asanaLiveSync.update({
        where: { workspaceId: sync.workspaceId },
        data: { catchUpFrom: earliest(sync.catchUpFrom, from) },
      });
    }
    return syncs.length;
  }

  private async syncWorkspace(sync: AsanaLiveSync, only: Set<string> | null): Promise<number> {
    const { workspaceId } = sync;
    const startedAt = new Date();

    const active = await this.prisma.importRun.findFirst({
      where: {
        workspaceId,
        status: { in: [ImportRunStatus.QUEUED, ImportRunStatus.RUNNING] },
        updatedAt: { gt: new Date(Date.now() - STALE_RUN_MS) },
      },
      select: { id: true },
    });
    // A full run is due next on this queue; what changes meanwhile is read after it.
    if (active) return 0;

    const lastRun = await this.prisma.importRun.findFirst({
      where: { workspaceId, source: ImportSource.ASANA, finishedAt: { not: null } },
      orderBy: { finishedAt: 'desc' },
      include: { workspace: { select: { createdById: true } } },
    });
    // Nothing imported yet: live sync follows an import, it does not make one.
    if (!lastRun) return 0;

    const run = await this.runFor(sync, lastRun);
    const followed = run.liveProjectGids();
    const streams = await this.readStreams(
      workspaceId,
      only ? followed.filter((gid) => only.has(gid)) : followed,
    );

    // Only a row an earlier release flagged; nothing asks for one any more.
    if (sync.needsFullSync) {
      await this.startFullRun(sync, lastRun.externalWorkspaceId);
      return 0;
    }

    // A lapsed stream missed events: catch up from the last time every
    // stream was read. Kept on the row first, since the streams already have
    // their new tokens and a failed catch-up must be tried again.
    const lapsedFrom = streams.lapsed
      ? (sync.caughtUpAt ?? lastRun.startedAt ?? lastRun.finishedAt)
      : null;
    const catchUpFrom = earliest(sync.catchUpFrom, lapsedFrom);
    if (lapsedFrom && catchUpFrom) {
      await this.prisma.asanaLiveSync.update({ where: { workspaceId }, data: { catchUpFrom } });
    }

    // The run is kept between full runs; who has been removed since is not.
    await run.readMembers();
    const { work, changes } = await this.applyEvents(run, streams.events);

    // A nudge stays quick: the next scheduled tick catches up. One that fails
    // stays due, and what the events brought is still announced.
    let caughtUp: CatchUpResult | null = null;
    let catchUpError: string | null = null;
    if (catchUpFrom && !only) {
      try {
        caughtUp = await this.catchUp(run, workspaceId, catchUpFrom);
        changes.push(...caughtUp.changes);
      } catch (error) {
        catchUpError = readableError(error);
        this.logger.warn({ err: error, workspaceId }, 'Asana catch-up failed; trying again');
      }
    }
    await this.announce(
      workspaceId,
      changes,
      work.sections,
      run,
      caughtUp?.reorderedProjectIds ?? [],
    );

    const updated = await this.applyProjects(run, work);
    // The slower look-rounds belong to the scheduled tick; a nudge stays quick.
    const definitions =
      !only && this.definitionsDue(workspaceId)
        ? await run.syncDefinitions((projectGid) => this.openStream(workspaceId, projectGid))
        : null;
    if (!only && this.webhooks?.enabled && this.webhooksDue(workspaceId)) {
      await this.webhooks.ensure(workspaceId, lastRun.externalWorkspaceId, run.liveProjectGids());
    }
    const count = changes.length + (await this.announceProjects(workspaceId, updated, definitions));

    const failures = run.takeFailures();
    const now = new Date();
    await this.prisma.asanaLiveSync.update({
      where: { workspaceId },
      data: {
        lastPolledAt: now,
        // Every stream read, and any catch-up due done: nothing before this
        // tick began is left unread. A nudge reads only some streams.
        ...(!only && (!catchUpFrom || caughtUp) ? { caughtUpAt: startedAt } : {}),
        ...(caughtUp ? { catchUpFrom: null, lastCatchUpAt: now } : {}),
        ...counted(sync, count, now),
        lastError: catchUpError
          ? clipError(`Catching up: ${catchUpError}`)
          : failures[0]
            ? clipError(`${failures[0].name ?? failures[0].externalId}: ${failures[0].message}`)
            : null,
      },
    });
    if (count > 0 || failures.length > 0) {
      this.logger.log(
        { workspaceId, changes: count, failures: failures.length },
        'Asana live sync applied changes',
      );
    }
    return count;
  }

  /** What the streams' events ask for, read again from Asana and written. */
  private async applyEvents(
    run: AsanaImportRun,
    events: ReadonlyMap<string, AsanaEvent[]>,
  ): Promise<{ work: LiveWork; changes: LiveChange[] }> {
    const work = emptyWork();
    for (const [projectGid, read] of events) addWork(work, projectGid, read);
    await this.findStoryTasks(work.stories, work.tasks, work.history, work.deletedStories);

    for (const projectGid of work.sections) await run.syncSections(projectGid);
    const changes = work.tasks.size > 0 ? await run.syncTasks([...work.tasks], work.history) : [];
    if (work.deletedStories.size > 0) {
      changes.push(...(await run.removeComments([...work.deletedStories])));
    }
    return { work, changes };
  }

  /** The projects whose own details, fields or members the events said changed. */
  private async applyProjects(run: AsanaImportRun, work: LiveWork): Promise<string[]> {
    const updated: string[] = [];
    for (const [projectGid, parts] of work.projects) {
      const projectId = await run.syncProject(projectGid, parts);
      if (projectId) updated.push(projectId);
    }
    return updated;
  }

  /**
   * Live sync for as long as a full run is writing its tasks, through that
   * run: a project at once when its webhook says it changed, and every
   * project on the usual interval.
   *
   * The run's lists were read before these changes, so the workspace is also
   * left due a catch-up from `startedAt`, which the first tick after the run
   * does: anything the run wrote from an older list is put right then.
   */
  beside(run: AsanaImportRun, workspaceId: string, startedAt: Date): BesideRun {
    let stopped = false;
    let wake: () => void = () => undefined;
    const stopping = new Promise<void>((resolve) => {
      wake = resolve;
    });
    const loop = (async () => {
      let heard = await this.webhooksHeard(workspaceId);
      let everyAt = 0;
      while (!stopped) {
        try {
          // Noted before the streams are read: one heard meanwhile is read again.
          const now = await this.webhooksHeard(workspaceId);
          const named = [...now].filter(([gid, at]) => at > (heard.get(gid) ?? 0));
          heard = now;
          if (Date.now() >= everyAt) {
            everyAt = Date.now() + this.config.asana.liveSyncIntervalMs;
            await this.besideRound(run, workspaceId, startedAt, null);
          } else if (named.length > 0) {
            const gids = new Set(named.map(([gid]) => gid));
            await this.besideRound(run, workspaceId, startedAt, gids);
          }
        } catch (error) {
          // The run goes on, and the catch-up after it reads what this missed.
          this.logger.warn({ err: error, workspaceId }, 'Live sync beside a full run failed');
        }
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([
          stopping,
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, BESIDE_POLL_MS);
          }),
        ]);
        clearTimeout(timer);
      }
    })().catch((error: unknown) => {
      this.logger.warn({ err: error, workspaceId }, 'Live sync beside a full run stopped');
    });

    return {
      stop: async () => {
        stopped = true;
        wake();
        await loop;
      },
    };
  }

  private async besideRound(
    run: AsanaImportRun,
    workspaceId: string,
    startedAt: Date,
    only: Set<string> | null,
  ): Promise<void> {
    const sync = await this.prisma.asanaLiveSync.findUnique({ where: { workspaceId } });
    if (!sync?.enabled) return;
    // Before the streams move on: a worker stopped here must still catch up.
    const catchUpFrom = earliest(sync.catchUpFrom, startedAt);
    if (catchUpFrom && catchUpFrom.getTime() !== sync.catchUpFrom?.getTime()) {
      await this.prisma.asanaLiveSync.update({ where: { workspaceId }, data: { catchUpFrom } });
    }

    const followed = run.liveProjectGids();
    const streams = await this.readStreams(
      workspaceId,
      only ? followed.filter((gid) => only.has(gid)) : followed,
    );
    const { work, changes } = await this.applyEvents(run, streams.events);
    await this.announce(workspaceId, changes, work.sections, run);
    const updated = await this.applyProjects(run, work);
    const count = changes.length + (await this.announceProjects(workspaceId, updated, null));

    const now = new Date();
    await this.prisma.asanaLiveSync.update({
      where: { workspaceId },
      data: { lastPolledAt: now, ...counted(sync, count, now) },
    });
    if (count > 0) {
      this.logger.log(
        { workspaceId, changes: count },
        'Asana live sync applied changes beside a full run',
      );
    }
  }

  /** When each project's webhook last said something changed, in milliseconds. */
  private async webhooksHeard(workspaceId: string): Promise<Map<string, number>> {
    const rows = await this.prisma.asanaWebhook.findMany({
      where: { workspaceId },
      select: { projectGid: true, lastEventAt: true },
    });
    return new Map(rows.map((row) => [row.projectGid, row.lastEventAt?.getTime() ?? 0]));
  }

  /** The workspace's prepared run, made again when a full run has changed the refs since. */
  private async runFor(
    sync: AsanaLiveSync,
    lastRun: {
      finishedAt: Date | null;
      externalWorkspaceId: string;
      startedById: string | null;
      workspace: { createdById: string };
    },
  ): Promise<AsanaImportRun> {
    const cached = this.prepared.get(sync.workspaceId);
    if (cached && lastRun.finishedAt && cached.at >= lastRun.finishedAt) return cached.run;

    const run = new AsanaImportRun(
      {
        prisma: this.prisma,
        asana: this.asana,
        storage: this.storage,
        logger: this.logger,
        concurrency: this.config.asana.concurrency,
        writeBack: this.writeBack,
      },
      null,
      sync.workspaceId,
      lastRun.externalWorkspaceId,
      sync.enabledById ?? lastRun.startedById ?? lastRun.workspace.createdById,
    );
    const at = new Date();
    await run.prepareLive();
    this.prepared.set(sync.workspaceId, { run, at });
    return run;
  }

  /**
   * Asana's changes since `from`, read by the run's catch-up, then the
   * workspace's people, teams and portfolios, which have no events. Returns
   * what it wrote, for the tick to announce.
   */
  private async catchUp(
    run: AsanaImportRun,
    workspaceId: string,
    from: Date,
  ): Promise<CatchUpResult> {
    const result = await run.catchUp(from);
    await run.syncWorkspaceExtras();
    this.logger.log(
      {
        workspaceId,
        since: from.toISOString(),
        read: result.read,
        reordered: result.reorderedProjectIds.length,
      },
      'Asana live sync caught up',
    );
    return result;
  }

  /**
   * Every project's events since its last token. A project without a token
   * gets one, which starts its stream now. A lapsed token means events were
   * missed, which a catch-up makes up.
   */
  private async readStreams(
    workspaceId: string,
    projectGids: string[],
  ): Promise<{ events: Map<string, AsanaEvent[]>; lapsed: boolean }> {
    const rows = await this.prisma.asanaEventStream.findMany({ where: { workspaceId } });
    const tokens = new Map(rows.map((row) => [row.projectGid, row.syncToken]));
    const events = new Map<string, AsanaEvent[]>();
    let lapsed = false;

    await pool(projectGids, Math.min(this.config.asana.concurrency, 5), async (projectGid) => {
      const known = tokens.get(projectGid) ?? null;
      let token = known;
      const read: AsanaEvent[] = [];
      try {
        for (let page = 0; page < MAX_PAGES; page += 1) {
          const answer = await this.asana.events(projectGid, token);
          token = answer.sync;
          if (answer.lapsed) {
            if (known) lapsed = true;
            break;
          }
          read.push(...answer.events);
          if (!answer.hasMore) break;
        }
      } catch (error) {
        // A project Asana no longer shows this token (deleted, made private)
        // has nothing to read, and a catch-up leaves it out too.
        if (error instanceof AsanaApiError && (error.status === 403 || error.status === 404))
          return;
        throw error;
      }
      if (read.length > 0) events.set(projectGid, read);
      if (token !== known) {
        await this.prisma.asanaEventStream.upsert({
          where: { workspaceId_projectGid: { workspaceId, projectGid } },
          create: { workspaceId, projectGid, syncToken: token },
          update: { syncToken: token },
        });
      }
    });
    return { events, lapsed };
  }

  /** Whether a workspace's fields, tags and projects are due a look; marks them looked at. */
  private definitionsDue(workspaceId: string): boolean {
    const every = this.config.asana.liveDefinitionsIntervalMs;
    if (!every) return false;
    const last = this.definitionsAt.get(workspaceId);
    if (last !== undefined && Date.now() - last < every) return false;
    this.definitionsAt.set(workspaceId, Date.now());
    return true;
  }

  /** Whether a workspace's webhooks are due a check; marks them checked. */
  private webhooksDue(workspaceId: string): boolean {
    const last = this.webhooksAt.get(workspaceId);
    if (last !== undefined && Date.now() - last < WEBHOOK_CHECK_MS) return false;
    this.webhooksAt.set(workspaceId, Date.now());
    return true;
  }

  /** A new project's event stream, opened before its tasks are read. */
  private async openStream(workspaceId: string, projectGid: string): Promise<void> {
    const answer = await this.asana.events(projectGid, null);
    await this.prisma.asanaEventStream.upsert({
      where: { workspaceId_projectGid: { workspaceId, projectGid } },
      create: { workspaceId, projectGid, syncToken: answer.sync },
      update: { syncToken: answer.sync },
    });
  }

  /** The tasks of comments whose events did not say; one Asana no longer has was deleted. */
  private async findStoryTasks(
    stories: Set<string>,
    tasks: Set<string>,
    history: Set<string>,
    deleted: Set<string>,
  ): Promise<void> {
    await pool([...stories], 5, async (gid) => {
      try {
        const story = await this.asana.get<{ target?: { gid: string } | null }>(`/stories/${gid}`, {
          opt_fields: 'target',
        });
        if (story.target?.gid) {
          tasks.add(story.target.gid);
          history.add(story.target.gid);
        }
      } catch (error) {
        // Deleted since it was written: deleted here too.
        if (error instanceof AsanaApiError && error.status === 404) deleted.add(gid);
      }
    });
  }

  /**
   * A full Sync again, queued behind this tick. The streams already have
   * their tokens, so what changes while it runs is read after it.
   */
  private async startFullRun(sync: AsanaLiveSync, asanaWorkspaceGid: string): Promise<void> {
    const run = await this.prisma.importRun.create({
      data: {
        workspaceId: sync.workspaceId,
        source: ImportSource.ASANA,
        externalWorkspaceId: asanaWorkspaceGid,
        startedById: sync.enabledById,
      },
    });
    const data: ImportJobData = { runId: run.id };
    await this.queue.add(ImportJob.ASANA, data, {
      jobId: `asana-${run.id}`,
      attempts: 20,
      backoff: { type: 'fixed', delay: 30_000 },
      removeOnComplete: { age: 86_400, count: 100 },
      removeOnFail: { age: 7 * 86_400 },
    });
    await this.prisma.asanaLiveSync.update({
      where: { workspaceId: sync.workspaceId },
      data: { needsFullSync: false, lastPolledAt: new Date() },
    });
    this.logger.log(
      { workspaceId: sync.workspaceId, runId: run.id },
      'Asana live sync queued a full run',
    );
  }

  /**
   * Projects that changed, told to whoever may see them, as a person's own
   * change is: a new one appears in lists and pickers, a changed one's page,
   * roster and fields refresh. A field's new definition reaches every project
   * using it. Returns how many, for the day's count.
   */
  private async announceProjects(
    workspaceId: string,
    updated: string[],
    definitions: DefinitionChanges | null,
  ): Promise<number> {
    const created = new Set(definitions?.createdProjectIds ?? []);
    const changed = new Set([...updated, ...(definitions?.updatedProjectIds ?? [])]);
    if (definitions && definitions.fieldIds.length > 0) {
      const using = await this.prisma.projectCustomField.findMany({
        where: { customFieldId: { in: definitions.fieldIds } },
        select: { projectId: true },
        distinct: ['projectId'],
      });
      for (const row of using) changed.add(row.projectId);
    }

    const occurredAt = new Date().toISOString();
    const projects = new Set([...created, ...changed]);
    for (const projectId of projects) {
      const event = created.has(projectId)
        ? ServerEvent.PROJECT_CREATED
        : ServerEvent.PROJECT_UPDATED;
      await this.relay.toProjectAudience(workspaceId, projectId, event, {
        workspaceId,
        projectId,
        id: projectId,
        occurredAt,
        source: 'asana',
      });
    }
    return projects.size;
  }

  /**
   * Tells open boards, task panels and lists what changed. A project whose
   * sections changed, or whose tasks were put back in Asana's order, is told
   * its whole list changed.
   */
  private async announce(
    workspaceId: string,
    changes: LiveChange[],
    sectionProjects: Set<string>,
    run: AsanaImportRun,
    reorderedProjectIds: readonly string[] = [],
  ): Promise<void> {
    const byProject = new Map<string, string[]>();
    for (const change of changes) {
      for (const projectId of change.projectIds) {
        byProject.set(projectId, [...(byProject.get(projectId) ?? []), change.taskId]);
      }
    }
    for (const projectGid of sectionProjects) {
      const projectId = run.projectIdOf(projectGid);
      if (projectId && !byProject.has(projectId)) byProject.set(projectId, []);
    }
    // One "the list changed" for the project: its order moved, not one task.
    for (const projectId of reorderedProjectIds) byProject.set(projectId, []);

    const occurredAt = new Date().toISOString();
    for (const [projectId, taskIds] of byProject) {
      const base = { workspaceId, projectId, occurredAt, source: 'asana' };
      if (taskIds.length === 0 || taskIds.length > ANNOUNCE_EACH_UP_TO) {
        await this.relay.toProjectAudience(
          workspaceId,
          projectId,
          ServerEvent.WORK_ITEM_UPDATED,
          base,
        );
        continue;
      }
      for (const taskId of new Set(taskIds)) {
        await this.relay.toProjectAudience(workspaceId, projectId, ServerEvent.WORK_ITEM_UPDATED, {
          ...base,
          workItemId: taskId,
          workItemType: WorkItemType.TASK,
        });
      }
    }
  }
}

/** The day's count of changes, started again on a new day; nothing when none. */
function counted(
  sync: Pick<AsanaLiveSync, 'countedOn' | 'changesToday'>,
  count: number,
  now: Date,
) {
  if (count === 0) return {};
  const today = now.toISOString().slice(0, 10);
  const sameDay = sync.countedOn?.toISOString().slice(0, 10) === today;
  return {
    lastChangeAt: now,
    changesToday: (sameDay ? sync.changesToday : 0) + count,
    countedOn: new Date(today),
  };
}

function clipError(message: string): string {
  return message.length > 500 ? `${message.slice(0, 499)}…` : message;
}

/** The earlier of two times, either of which may be missing. */
export function earliest(a: Date | null | undefined, b: Date | null | undefined): Date | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return a <= b ? a : b;
}
