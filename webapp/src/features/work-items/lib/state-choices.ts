import {
  TASK_PRIORITIES,
  TASK_PRIORITY_DISPLAY,
  TASK_STATUSES,
  TASK_STATUS_DISPLAY,
} from '@coretask/contracts';
import type { ProjectFieldMetadata, Task, WorkItemStateRef } from '@coretask/types';

import { rowPriorityRef, rowStatusRef } from './work-item-row';

/*
 * The built-in lists, for a project whose definitions have not loaded. Their
 * ids are the enum names, which the API takes in place of a definition's.
 */
const BUILT_IN_STATUSES: WorkItemStateRef[] = TASK_STATUSES.map((id) => ({
  id,
  ...TASK_STATUS_DISPLAY[id],
}));
const BUILT_IN_PRIORITIES: WorkItemStateRef[] = TASK_PRIORITIES.map((id) => ({
  id,
  ...TASK_PRIORITY_DISPLAY[id],
}));

/** The statuses a task here can be given: the project's own, in its order. */
export function statusOptions(metadata: ProjectFieldMetadata | undefined): WorkItemStateRef[] {
  return metadata?.statuses.length ? metadata.statuses : BUILT_IN_STATUSES;
}

/** The priorities a task here can be given: the workspace's, in its order. */
export function priorityOptions(metadata: ProjectFieldMetadata | undefined): WorkItemStateRef[] {
  return metadata?.priorities.length ? metadata.priorities : BUILT_IN_PRIORITIES;
}

/** A task's status by its own name, or the built-in one on a row that has only that. */
export function taskStatusRef(task: Task): WorkItemStateRef {
  return rowStatusRef(task) ?? { id: task.status, ...TASK_STATUS_DISPLAY[task.status] };
}

export function taskPriorityRef(task: Task): WorkItemStateRef {
  return rowPriorityRef(task) ?? { id: task.priority, ...TASK_PRIORITY_DISPLAY[task.priority] };
}

/** "None" is the absence of a priority, so it is drawn as one rather than as a badge. */
export function isNoPriority(priority: WorkItemStateRef): boolean {
  return priority.name === TASK_PRIORITY_DISPLAY.NONE.name;
}

/**
 * The entry of a list that a held value is, or nothing when it is on no line.
 *
 * The same name under another id is the same entry. A project that starts its
 * own statuses gets copies of the workspace's, and tasks from before keep the
 * originals; a task older than definitions holds only the built-in value. Two
 * entries called "Done" would be one too many, in a picker as in a grouping.
 */
export function listedState<Listed extends { id: string; name: string }>(
  listed: readonly Listed[],
  held: { id: string; name: string },
): Listed | undefined {
  const name = held.name.toLowerCase();

  return (
    listed.find((entry) => entry.id === held.id) ??
    listed.find((entry) => entry.name.toLowerCase() === name)
  );
}

/**
 * What a picker lists for a task, and which entry of it the task holds.
 *
 * A task can hold a value the list does not offer: one archived while the task
 * itself was deleted, or another project's on a task linked in. That one is
 * added at the end, so the picker never opens with nothing chosen.
 */
export function stateChoices(
  offered: WorkItemStateRef[],
  held: WorkItemStateRef,
): { options: WorkItemStateRef[]; value: string } {
  const same = listedState(offered, held);

  return same
    ? { options: offered, value: same.id }
    : { options: [...offered, held], value: held.id };
}
