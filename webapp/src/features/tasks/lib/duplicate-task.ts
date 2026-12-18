import { TASK_TITLE_MAX_LENGTH } from '@coretask/contracts';
import type { CreateTaskPayload, Task } from '@coretask/types';

/**
 * What "Duplicate task" creates. A copy carries what describes the work —
 * name, notes, dates, owner, priority, kind, place — and leaves its history
 * behind: comments, attachments and completion stay with the original, as in
 * Asana's default duplicate. It lands right after the original, where the
 * person who asked for it is looking.
 */
export function duplicateTaskPayload(task: Task): CreateTaskPayload {
  return {
    title: `${task.title} (copy)`.slice(0, TASK_TITLE_MAX_LENGTH),
    ...(task.description ? { description: task.description } : {}),
    projectId: task.projectId,
    sectionId: task.sectionId,
    parentTaskId: task.parentTaskId,
    priority: task.priority,
    assigneeId: task.assigneeId,
    startDate: task.startDate,
    dueDate: task.dueDate,
    ...(task.kind ? { kind: task.kind } : {}),
    afterTaskId: task.id,
  };
}
