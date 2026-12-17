import type { MyTasksBucket } from '@coretask/contracts';

import type { Task, UserRef } from './work-items.js';

/** Who has liked a task — Asana's thumbs-up in the pane's top bar. */
export interface TaskLikes {
  count: number;
  likedByMe: boolean;
  /** In the order they liked it, for the tooltip. */
  users: UserRef[];
}

/** The other end of a dependency, as the pane lists it. */
export interface DependencyTask {
  /** The edge itself — what removing the dependency deletes. */
  dependencyId: string;
  id: string;
  title: string;
  isCompleted: boolean;
  dueDate: string | null;
  assignee: UserRef | null;
  project: { id: string; name: string; color: string } | null;
}

/**
 * A task's place in the dependency graph, one step out each way.
 *
 * `blockedBy` is what this task is waiting on; `blocking` is what is waiting
 * on it. A task with an incomplete `blockedBy` entry is "blocked" in Asana's
 * sense: it should not start yet.
 */
export interface TaskDependencies {
  blockedBy: DependencyTask[];
  blocking: DependencyTask[];
}

export type DependencyDirection = 'BLOCKED_BY' | 'BLOCKING';

/** One dependency inside a project, as its Timeline draws it. */
export interface ProjectDependency {
  id: string;
  /** The task that has to finish first. */
  blockingId: string;
  /** The task waiting on it. */
  blockedId: string;
}

export interface AddDependencyPayload {
  /** The other task. */
  taskId: string;
  /** `BLOCKED_BY`: this task waits on `taskId`. `BLOCKING`: `taskId` waits on this one. */
  direction: DependencyDirection;
}

/** A starred project, as the sidebar lists it. */
export interface StarredProject {
  id: string;
  name: string;
  key: string;
  color: string;
  status: string;
  position: number;
}

/**
 * Someone's own order for Browse projects, first to last. Projects missing
 * from it have not been placed yet and sort above the ones that have.
 */
export interface ProjectOrder {
  projectIds: string[];
}

/** Replaces the caller's whole order; an empty list clears it. */
export interface SetProjectOrderPayload {
  projectIds: string[];
}

/** My Tasks' nested rows: the parents asked for, and every open subtask of theirs. */
export interface MyTaskFamilies {
  /** Those the caller can see, whoever they are assigned to. */
  parents: Task[];
  /** In each parent's own order; whoever has them, or nobody. */
  subtasks: Task[];
}

/** Where one of my tasks sits in My Tasks. Absent means "Recently assigned". */
export interface MyTaskPlacement {
  taskId: string;
  bucket: MyTasksBucket;
  /** When its owner last moved it — a move made today outranks the auto-sort rules. */
  placedAt?: string;
}
