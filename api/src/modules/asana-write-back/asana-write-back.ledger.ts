import { Injectable } from '@nestjs/common';
import { AsanaWriteBackKind, AsanaWriteBackStatus, ImportSource } from '@prisma/client';

import { PrismaService } from '../../database/prisma.service';

/** How long a read of the settings, or of which projects came from Asana, is trusted. */
const SETTINGS_TTL_MS = 5_000;
/** How long a read of the changes in flight is trusted. */
const OPEN_TTL_MS = 2_000;
/** Sent changes the import still asks about: whose history lines they made. */
const SENT_HORIZON_MS = 2 * 86_400_000;
/** A history line Asana wrote this soon around a write is that write's. */
const OWN_STORY_BEFORE_MS = 5_000;
const OWN_STORY_AFTER_MS = 30_000;

/**
 * The task columns each Asana field is written to. While a change to the
 * field is on its way, the import keeps these as CoreTask has them.
 */
export const COLUMNS_OF_FIELD: Record<string, readonly string[]> = {
  name: ['title'],
  notes: ['description'],
  completed: ['status', 'statusDefinitionId', 'completedAt'],
  assignee: ['assigneeId'],
  due: ['dueDate', 'dueAt'],
  start: ['startDate', 'startAt'],
  section: ['sectionId', 'position'],
  // Not columns of the task: held, the import leaves the task's tags alone.
  tags: ['tags'],
};

/** A change to a task's tags, as a change's field. */
export const TAGS = 'tags';

const CUSTOM = 'custom:';

/** A custom field's value, as a change's field: by the CoreTask field's id. */
export function customField(fieldId: string): string {
  return `${CUSTOM}${fieldId}`;
}

/** The CoreTask field a change's field names, when it names one. */
export function customFieldId(field: string): string | null {
  return field.startsWith(CUSTOM) ? field.slice(CUSTOM.length) : null;
}

export interface WriteBackSettings {
  enabled: boolean;
  allProjects: boolean;
  projectIds: ReadonlySet<string>;
  actorGid: string | null;
}

interface OpenChange {
  taskId: string;
  projectId: string;
  kind: AsanaWriteBackKind;
  fields: string[];
  status: AsanaWriteBackStatus;
  asanaGid: string | null;
  sendStartedAt: Date | null;
  sentAt: Date | null;
  title: string;
}

interface OpenChanges {
  at: number;
  byTask: Map<string, OpenChange[]>;
  /** Comments CoreTask posted: Asana's copy is not imported over CoreTask's. */
  stories: Set<string>;
  creating: OpenChange[];
}

/**
 * What write-back has on the go, as the rest of the system needs to know it:
 * whether a project sends (so CoreTask's rules stand down there), and, for
 * the import, which of Asana's values to leave alone for now.
 *
 * Reads are cached for a few seconds. A change of settings takes that long
 * to reach every reader, which is all a switch needs; the import asks about
 * every task it writes, and must not cost a query each time.
 */
@Injectable()
export class AsanaWriteBackLedger {
  private readonly settings = new Map<string, { at: number; value: WriteBackSettings | null }>();
  private readonly imported = new Map<string, { at: number; ids: Set<string> }>();
  private readonly open = new Map<string, OpenChanges>();

  constructor(private readonly prisma: PrismaService) {}

  /** The workspace's settings; null when write-back was never set up there. */
  async settingsOf(workspaceId: string): Promise<WriteBackSettings | null> {
    const cached = this.settings.get(workspaceId);
    if (cached && Date.now() - cached.at < SETTINGS_TTL_MS) return cached.value;

    const row = await this.prisma.asanaWriteBack.findUnique({ where: { workspaceId } });
    const value = row
      ? {
          enabled: row.enabled,
          allProjects: row.allProjects,
          projectIds: new Set(row.projectIds),
          actorGid: row.actorGid,
        }
      : null;
    this.settings.set(workspaceId, { at: Date.now(), value });
    return value;
  }

  /** Whether this project sends its changes to Asana now. */
  async covers(workspaceId: string, projectId: string | null | undefined): Promise<boolean> {
    if (!projectId) return false;
    const settings = await this.settingsOf(workspaceId);
    if (!settings?.enabled) return false;
    if (settings.allProjects) return (await this.importedProjects(workspaceId)).has(projectId);
    return settings.projectIds.has(projectId);
  }

  /** Everything here goes stale at once: a setting changed, or a change was sent. */
  forget(workspaceId: string): void {
    this.settings.delete(workspaceId);
    this.imported.delete(workspaceId);
    this.open.delete(workspaceId);
  }

  /**
   * What the import may do with a copy of a task it began reading at `readAt`:
   * the columns to keep as CoreTask has them, because a change to them is
   * still on its way to Asana (sending, or waiting, also while sending is
   * switched off), and whether the copy is out of date because a change made
   * here reached Asana since. Such a copy may be from before the
   * change, and Asana's `modified_at` cannot say so: a move to another section
   * does not count as modifying the task there.
   *
   * Both from one look at the changes, so one that is sent in between is seen
   * as either on its way or sent, never as neither.
   */
  async copyState(
    workspaceId: string,
    taskId: string,
    readAt: Date,
  ): Promise<{ held: Set<string>; outdated: boolean }> {
    const changes = (await this.openChanges(workspaceId))?.byTask.get(taskId) ?? [];
    return {
      held: columnsHeldBy(changes),
      outdated: changes.some(
        (change) =>
          (change.kind === AsanaWriteBackKind.MOVE_TASK ||
            change.kind === AsanaWriteBackKind.UPDATE_TASK) &&
          change.sentAt !== null &&
          change.sentAt >= readAt,
      ),
    };
  }

  /**
   * Whether a line of a task's history in Asana was written by a change
   * CoreTask sent: by the token's account, while that change was being sent.
   * CoreTask has its own line for it already, naming who made the change.
   */
  async isOwnHistory(
    workspaceId: string,
    taskId: string,
    story: { created_at?: string; created_by?: { gid?: string } | null },
  ): Promise<boolean> {
    const settings = await this.settingsOf(workspaceId);
    if (!settings?.actorGid || story.created_by?.gid !== settings.actorGid) return false;
    const at = story.created_at ? Date.parse(story.created_at) : NaN;
    if (!Number.isFinite(at)) return false;

    const open = await this.openChanges(workspaceId);
    return (open?.byTask.get(taskId) ?? []).some((change) => {
      if (!change.sendStartedAt || !change.sentAt) return false;
      return (
        at >= change.sendStartedAt.getTime() - OWN_STORY_BEFORE_MS &&
        at <= change.sentAt.getTime() + OWN_STORY_AFTER_MS
      );
    });
  }

  /** Whether a comment in Asana is one CoreTask posted lately. */
  async isPostedComment(workspaceId: string, storyGid: string): Promise<boolean> {
    return (await this.openChanges(workspaceId))?.stories.has(storyGid) ?? false;
  }

  /**
   * Whether a task of this name is being made in Asana from CoreTask right
   * now. The import holds off a task it has no ref for until the send has
   * written one, so Asana's copy never comes back as a second task.
   */
  async isBeingCreated(workspaceId: string, title: string): Promise<boolean> {
    const open = await this.openChanges(workspaceId);
    return (open?.creating ?? []).some((change) => change.title === title);
  }

  private async importedProjects(workspaceId: string): Promise<Set<string>> {
    const cached = this.imported.get(workspaceId);
    if (cached && Date.now() - cached.at < SETTINGS_TTL_MS * 12) return cached.ids;
    const refs = await this.prisma.externalRef.findMany({
      where: { workspaceId, source: ImportSource.ASANA, entityType: 'project' },
      select: { entityId: true },
    });
    const ids = new Set(refs.map((ref) => ref.entityId));
    this.imported.set(workspaceId, { at: Date.now(), ids });
    return ids;
  }

  /** Null, and no query, in a workspace that never set write-back up. */
  private async openChanges(workspaceId: string): Promise<OpenChanges | null> {
    if (!(await this.settingsOf(workspaceId))) return null;
    const cached = this.open.get(workspaceId);
    if (cached && Date.now() - cached.at < OPEN_TTL_MS) return cached;

    const rows = await this.prisma.asanaWriteBackChange.findMany({
      where: {
        workspaceId,
        OR: [
          { status: { in: [AsanaWriteBackStatus.PENDING, AsanaWriteBackStatus.SENDING] } },
          {
            status: { in: [AsanaWriteBackStatus.SENT, AsanaWriteBackStatus.CONFLICT] },
            sentAt: { gt: new Date(Date.now() - SENT_HORIZON_MS) },
          },
        ],
      },
      select: {
        taskId: true,
        projectId: true,
        kind: true,
        fields: true,
        status: true,
        asanaGid: true,
        sendStartedAt: true,
        sentAt: true,
        task: { select: { title: true } },
      },
    });

    const open: OpenChanges = {
      at: Date.now(),
      byTask: new Map(),
      stories: new Set(),
      creating: [],
    };
    for (const row of rows) {
      const change: OpenChange = { ...row, title: row.task.title };
      const list = open.byTask.get(row.taskId) ?? [];
      list.push(change);
      open.byTask.set(row.taskId, list);
      if (row.kind === AsanaWriteBackKind.ADD_COMMENT && row.asanaGid)
        open.stories.add(row.asanaGid);
      if (
        row.kind === AsanaWriteBackKind.CREATE_TASK &&
        row.status === AsanaWriteBackStatus.SENDING
      ) {
        open.creating.push(change);
      }
    }
    this.open.set(workspaceId, open);
    return open;
  }
}

/** The task columns changes still on their way to Asana hold. */
function columnsHeldBy(changes: readonly OpenChange[]): Set<string> {
  const held = new Set<string>();
  for (const change of changes) {
    if (
      change.status !== AsanaWriteBackStatus.PENDING &&
      change.status !== AsanaWriteBackStatus.SENDING
    ) {
      continue;
    }
    for (const field of change.kind === AsanaWriteBackKind.MOVE_TASK
      ? ['section']
      : change.fields) {
      // A custom field is held by its own name: the import checks each one.
      const columns = COLUMNS_OF_FIELD[field] ?? (customFieldId(field) ? [field] : []);
      for (const column of columns) held.add(column);
    }
  }
  return held;
}
