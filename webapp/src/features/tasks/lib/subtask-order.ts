/**
 * The order a task's or ticket's subtasks are shown in: by when they are due.
 *
 * 1. Earliest due date first, so the overdue ones are at the top.
 * 2. On one day, those with a time by that time, then those with none — the
 *    order the calendar feed already gives a day (`dueDate`, then `dueAt`,
 *    which Postgres puts last when it is empty).
 * 3. No due date at all goes last.
 * 4. Anything still level keeps the stored order: position, then id.
 *
 * For display only. The API, and everything reading it — the
 * `GET /tasks/{id}/subtasks` route outside automations use, Asana sync,
 * recurring tasks, templates, export — keeps `position` order, and nothing
 * here writes one.
 */
export interface DueOrdered {
  id: string;
  position: number;
  /** The calendar date, at UTC midnight. Only the date part is read. */
  dueDate: string | null;
  /** The exact due instant when a time was chosen. */
  dueAt: string | null;
}

/** `YYYY-MM-DD` sorts as text in date order, so no parsing is needed. */
const dayOf = (subtask: DueOrdered) => subtask.dueDate?.slice(0, 10) ?? null;

/** An instant, or null for an all-day date (or a time that cannot be read). */
function timeOf(subtask: DueOrdered): number | null {
  if (!subtask.dueAt) return null;
  const time = Date.parse(subtask.dueAt);
  return Number.isNaN(time) ? null : time;
}

/** Empty last, whichever side it is on. */
function nullsLast<T>(a: T | null, b: T | null, compare: (a: T, b: T) => number): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return compare(a, b);
}

export function compareSubtasksByDue(a: DueOrdered, b: DueOrdered): number {
  return (
    nullsLast(dayOf(a), dayOf(b), (x, y) => (x < y ? -1 : x > y ? 1 : 0)) ||
    nullsLast(timeOf(a), timeOf(b), (x, y) => x - y) ||
    a.position - b.position ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

/** A sorted copy; the list it is given is left as it was. */
export function sortSubtasksByDue<T extends DueOrdered>(subtasks: readonly T[]): T[] {
  return [...subtasks].sort(compareSubtasksByDue);
}
