import type { Task } from '@coretask/types';
import { ListTree, MessageSquare, type LucideIcon } from 'lucide-react';

/**
 * Asana's counts beside a task's name: how many subtasks are done and how much
 * has been said, each shown only when there is something to count. Shared by My
 * Tasks and the project List, so the two read the same.
 */
export function TaskCounts({
  task,
}: {
  task: Pick<Task, 'subtaskCount' | 'completedSubtaskCount' | 'commentCount'>;
}) {
  return (
    <>
      {task.subtaskCount > 0 && (
        <RowCount
          icon={ListTree}
          value={`${task.completedSubtaskCount}/${task.subtaskCount}`}
          label={`${task.completedSubtaskCount} of ${task.subtaskCount} subtasks done`}
        />
      )}
      {task.commentCount > 0 && (
        <RowCount
          icon={MessageSquare}
          value={task.commentCount}
          label={`${task.commentCount} ${task.commentCount === 1 ? 'comment' : 'comments'}`}
        />
      )}
    </>
  );
}

/** A number and its icon; `label` says both aloud and on hover. */
export function RowCount({
  icon: Icon,
  value,
  label,
}: {
  icon: LucideIcon;
  value: string | number;
  label: string;
}) {
  return (
    <span
      title={label}
      className="inline-flex shrink-0 items-center gap-1 self-center text-xs tabular-nums text-muted-foreground"
    >
      <span aria-hidden="true">{value}</span>
      <Icon className="size-3.5" aria-hidden="true" />
      {/* The comma keeps it apart from the name when both sit in one button. */}
      <span className="sr-only">, {label}</span>
    </span>
  );
}
