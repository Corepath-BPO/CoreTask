/**
 * A row menu's "Add subtask", from a row that cannot grow one in place — a
 * board card, a My Tasks line, a subtask in the List. It opens the task's pane
 * with the subtask input ready. The pane is opened through the URL, which
 * carries only the task, so the request rides beside it here: set as the pane
 * is asked to open, and taken once by the pane that shows that task.
 */
let pending: { taskId: string; at: number } | null = null;

/** Long enough for the task to load into the pane; short enough not to linger. */
const FRESH_FOR_MS = 15_000;

export function requestSubtaskInput(taskId: string): void {
  pending = { taskId, at: Date.now() };
}

/** Whether a request for this task is waiting; taking it clears it. */
export function takeSubtaskInput(taskId: string): boolean {
  if (!pending || pending.taskId !== taskId) return false;
  const fresh = Date.now() - pending.at <= FRESH_FOR_MS;
  pending = null;
  return fresh;
}
