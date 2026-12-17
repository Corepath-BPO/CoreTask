import { TaskStatus } from '@coretask/contracts';
import type { MyTaskFamilies, Task } from '@coretask/types';

/** A task in My Tasks with the subtasks nested under it. */
export interface FamilyRow {
  task: Task;
  /** The reader's own; otherwise it is here for a subtask, or a parent, of theirs. */
  mine: boolean;
  children: FamilyRow[];
  /** Its finished subtasks, which are not among `children`. */
  finished: number;
}

/**
 * One My Tasks section as main tasks with their subtasks under them.
 *
 * `here` is the reader's tasks in this section, in order, and `all` every one
 * of theirs. Each goes under its parent when that is in this section too; a
 * parent that is not (someone else's, or placed in another section) is drawn
 * at the top to hold it. The rest of each family comes from `families`, once
 * read. A subtask of the reader's own in another section stays there, so it
 * never shows twice.
 */
export function familiesOf(
  here: readonly Task[],
  all: readonly Task[],
  families: MyTaskFamilies | undefined,
): FamilyRow[] {
  const mineHere = new Map(here.map((task) => [task.id, task]));
  const mine = new Set(all.map((task) => task.id));
  const parents = new Map((families?.parents ?? []).map((task) => [task.id, task]));

  const open = new Map<string, Task[]>();
  for (const subtask of families?.subtasks ?? []) {
    const parentId = subtask.parentTaskId as string;
    open.set(parentId, [...(open.get(parentId) ?? []), subtask]);
  }
  const own = new Map<string, Task[]>();
  for (const task of here) {
    if (task.parentTaskId) {
      own.set(task.parentTaskId, [...(own.get(task.parentTaskId) ?? []), task]);
    }
  }

  const rowOf = (task: Task): FamilyRow => {
    const read = open.get(task.id) ?? [];
    const readIds = new Set(read.map((subtask) => subtask.id));
    const children = [
      ...read.filter((subtask) => mineHere.has(subtask.id) || !mine.has(subtask.id)),
      // Until the family is read, and any it does not have.
      ...(own.get(task.id) ?? []).filter((subtask) => !readIds.has(subtask.id)),
    ].map((subtask) => rowOf(mineHere.get(subtask.id) ?? subtask));
    return {
      task,
      mine: mineHere.has(task.id),
      children,
      // Unknown until the family is read: the parent alone says how many in all.
      finished: parents.has(task.id) ? Math.max(0, task.subtaskCount - read.length) : 0,
    };
  };

  const tops = new Map<string, Task>();
  for (const task of here) {
    const parentId = task.parentTaskId;
    if (!parentId) {
      tops.set(task.id, task);
      continue;
    }
    if (mineHere.has(parentId) || tops.has(parentId)) continue;
    const parent = parents.get(parentId);
    // A parent that is itself an open subtask of a task here is drawn there.
    const under = parent?.parentTaskId ? open.get(parent.parentTaskId) : undefined;
    if (
      parent?.parentTaskId &&
      mineHere.has(parent.parentTaskId) &&
      under?.some((subtask) => subtask.id === parentId)
    ) {
      continue;
    }
    tops.set(parentId, parent ?? unreadParent(task));
  }
  return [...tops.values()].map(rowOf);
}

/** The parents whose families these rows need read. */
export function parentsToRead(rows: readonly FamilyRow[]): string[] {
  return rows.flatMap((row) => [
    ...(!row.mine || row.task.subtaskCount > 0 ? [row.task.id] : []),
    ...parentsToRead(row.children.filter((child) => child.mine)),
  ]);
}

/** A parent as its subtask names it, until it is read. */
function unreadParent(subtask: Task): Task {
  return {
    ...subtask,
    id: subtask.parentTaskId as string,
    parentTaskId: null,
    parent: null,
    title: subtask.parent?.title ?? 'Parent task',
    status: TaskStatus.TODO,
    assignee: null,
    assigneeId: null,
    dueDate: null,
    startDate: null,
    tags: [],
    subtaskCount: 0,
    completedSubtaskCount: 0,
  };
}
