import type { AsanaWriteBackKind, AsanaWriteBackStatus } from '@coretask/contracts';

/** What became of a change on its way to Asana. */
export type AsanaSyncChangeStatus = AsanaWriteBackStatus;

export type AsanaSyncChangeKind = AsanaWriteBackKind;

/** A project that came from Asana, which may send its changes back. */
export interface AsanaSyncProject {
  id: string;
  name: string;
  archived: boolean;
}

/** Admin console › Apps › Asana sync. */
export interface AsanaSyncStatus {
  /** Whether this workspace holds the Asana import, which is where syncing happens. */
  available: boolean;
  /** Why not, when it is not. */
  reason: string | null;
  /** Live sync, Asana into CoreTask. Switched on and off on Integrations › Asana. */
  fromAsana: {
    enabled: boolean;
    lastPolledAt: string | null;
    lastChangeAt: string | null;
    changesToday: number;
    lastError: string | null;
  };
  /** Write-back, CoreTask into Asana. */
  toAsana: {
    enabled: boolean;
    /** Every project that came from Asana, rather than `projectIds`. */
    allProjects: boolean;
    projectIds: string[];
    enabledBy: { id: string; name: string } | null;
    enabledAt: string | null;
    lastSentAt: string | null;
    sentToday: number;
    lastError: string | null;
    lastErrorAt: string | null;
    /** Changes waiting, and those that need a look. */
    counts: { pending: number; failed: number; conflict: number; skipped: number };
  };
  /** The projects that came from Asana, to choose from. */
  projects: AsanaSyncProject[];
}

/** One change on its way to Asana, or what became of it. */
export interface AsanaSyncChange {
  id: string;
  kind: AsanaSyncChangeKind;
  status: AsanaSyncChangeStatus;
  /** Asana's names for what changed: name, notes, completed, assignee, due, start, section. */
  fields: string[];
  reason: string | null;
  /** A conflict's two values, by field. */
  detail: Record<string, { coretask: unknown; asana: unknown }> | null;
  task: { id: string; title: string };
  project: { id: string; name: string } | null;
  /** The person who made the change. */
  actor: { id: string; name: string } | null;
  attempts: number;
  createdAt: string;
  sentAt: string | null;
  nextAttemptAt: string | null;
}

export interface UpdateAsanaSyncInput {
  enabled?: boolean;
  allProjects?: boolean;
  projectIds?: string[];
}
