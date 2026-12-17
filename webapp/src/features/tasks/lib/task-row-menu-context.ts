import type { Task } from '@coretask/types';
import { createContext, useContext } from 'react';

/** What a row can add to its menu, because only the row can do it. */
export interface TaskRowMenuExtras {
  /**
   * Adds a subtask in place — the List's top-level row opens its own add line.
   * Left out, "Add subtask" opens the task's pane with its subtask input ready.
   */
  addSubtask?: (() => void) | undefined;
}

/** What a row calls from `onContextMenu`. */
export type OpenTaskRowMenu = (
  event: React.MouseEvent<HTMLElement>,
  task: Task,
  extras?: TaskRowMenuExtras,
) => void;

/** Provided by `TaskRowMenuProvider`; apart from the component, for fast refresh. */
export const TaskRowMenuContext = createContext<OpenTaskRowMenu | null>(null);

/**
 * The opener for the surrounding provider's menu. Null outside one, where a
 * right-click stays the browser's own.
 */
export function useTaskRowMenu(): OpenTaskRowMenu | null {
  return useContext(TaskRowMenuContext);
}
