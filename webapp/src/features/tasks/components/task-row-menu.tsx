import {
  TASK_KINDS,
  TASK_KIND_LABEL,
  TaskKind,
  TaskStatus,
  WorkspaceRole,
  hasAtLeastRole,
} from '@coretask/contracts';
import type { Task } from '@coretask/types';
import {
  CircleCheck,
  Copy,
  ExternalLink,
  Eye,
  Link2,
  ListPlus,
  ListTree,
  Repeat2,
  Trash2,
  Zap,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useManualRules, useRunRule } from '@/features/automations/hooks/use-automations';
import { useProject } from '@/features/projects/hooks/use-projects';
import { roleForProjectItem } from '@/features/projects/lib/project-access';
import { isTicketRow } from '@/features/work-items/lib/work-item-row';
import { useStableCallback } from '@/lib/hooks/use-stable-callback';

import { useCreateTask, useDeleteTask, useUpdateTask } from '../hooks/use-tasks';
import { duplicateTaskPayload } from '../lib/duplicate-task';
import { requestSubtaskInput } from '../lib/subtask-intent';
import { taskLink } from '../lib/task-link';
import { completeLabel, kindOf } from '../lib/task-kinds';
import {
  TaskRowMenuContext,
  type OpenTaskRowMenu,
  type TaskRowMenuExtras,
} from '../lib/task-row-menu-context';
import { FollowUpTaskDialog, type FollowUpSource } from './follow-up-task-dialog';

interface MenuTarget {
  task: Task;
  extras: TaskRowMenuExtras | undefined;
  x: number;
  y: number;
  /** What had focus when the menu opened, so closing it can hand focus back. */
  opener: HTMLElement | null;
}

/** A right-click in a field is for cut, copy and paste: the browser keeps it. */
function isTextEntry(target: EventTarget): boolean {
  return (
    target instanceof Element &&
    target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]') !==
      null
  );
}

/**
 * Where the menu opens: at the pointer, or — opened from the keyboard's menu
 * key, which fires at no pointer — under the focused control.
 */
function anchorOf(event: React.MouseEvent<HTMLElement>): { x: number; y: number } {
  if (event.clientX !== 0 || event.clientY !== 0) return { x: event.clientX, y: event.clientY };
  const from = event.target instanceof Element ? event.target : event.currentTarget;
  const rect = from.getBoundingClientRect();
  return { x: rect.left, y: rect.bottom };
}

interface TaskRowMenuProviderProps {
  workspaceId: string | undefined;
  /** The reader's role as the page knows it; each task's project caps it further. */
  role: WorkspaceRole;
  /** The page's own ceiling — false on an archived project's board. */
  canEdit?: boolean;
  /** The page's own ceiling on Delete, which the task route allows anyone who may edit. */
  canArchive?: boolean;
  onOpenTask: (taskId: string) => void;
  children: ReactNode;
}

/**
 * Asana's right-click menu for a task row, shared by every surface that
 * lists tasks: one menu per page rather than one per row, opened where the
 * click landed. Rows reach it through `useTaskRowMenu` (task-row-menu-context).
 */
export function TaskRowMenuProvider({
  workspaceId,
  role,
  canEdit = true,
  canArchive = true,
  onOpenTask,
  children,
}: TaskRowMenuProviderProps) {
  const [target, setTarget] = useState<MenuTarget | null>(null);
  // Held here, not in the menu: the dialog outlives the menu that opened it.
  const [followUpFor, setFollowUpFor] = useState<FollowUpSource | null>(null);

  // Stable, so handing it to memoized rows re-renders none of them.
  const open = useStableCallback<Parameters<OpenTaskRowMenu>, void>((event, task, extras) => {
    // A nested row already answered this click; a field keeps its own menu.
    if (event.defaultPrevented || isTextEntry(event.target)) return;
    /*
     * React bubbles through portals, so a right-click in a row's popover —
     * a cell editor, a picker — would arrive here as the row's. Only a click
     * on the row itself opens the row's menu.
     */
    if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
    event.preventDefault();
    setTarget({
      task,
      extras,
      ...anchorOf(event),
      opener: document.activeElement instanceof HTMLElement ? document.activeElement : null,
    });
  });

  return (
    <TaskRowMenuContext.Provider value={open}>
      {children}
      {target && (
        <TaskRowMenu
          // A right-click elsewhere while one is open moves the menu there.
          key={`${target.task.id}:${target.x}:${target.y}`}
          target={target}
          workspaceId={workspaceId}
          role={role}
          canEdit={canEdit}
          canArchive={canArchive}
          onOpenTask={onOpenTask}
          onFollowUp={setFollowUpFor}
          onClose={() => setTarget(null)}
        />
      )}
      {followUpFor && (
        <FollowUpTaskDialog
          workspaceId={workspaceId}
          source={followUpFor}
          open
          onOpenChange={(next) => !next && setFollowUpFor(null)}
          onCreated={onOpenTask}
        />
      )}
    </TaskRowMenuContext.Provider>
  );
}

/**
 * The menu itself, mounted only while open: the task's project, and its
 * manual rules, are read for the task that was clicked.
 */
function TaskRowMenu({
  target,
  workspaceId,
  role,
  canEdit,
  canArchive,
  onOpenTask,
  onFollowUp,
  onClose,
}: {
  target: MenuTarget;
  workspaceId: string | undefined;
  role: WorkspaceRole;
  canEdit: boolean;
  canArchive: boolean;
  onOpenTask: (taskId: string) => void;
  onFollowUp: (source: FollowUpSource) => void;
  onClose: () => void;
}) {
  const { task, extras } = target;
  const ticket = isTicketRow(task);
  const noun = ticket ? 'ticket' : 'task';

  // Usually cached by the page already. Until it lands the cap is unknown, and
  // the menu offers only what reading allows — the pane's "…" menu's rule.
  const { data: project } = useProject(workspaceId, task.projectId ?? '');
  const effective = roleForProjectItem(task.projectId, project, role);
  // A ticket is changed through its own routes, which this menu does not speak.
  const editable = canEdit && !ticket && hasAtLeastRole(effective, WorkspaceRole.MEMBER);
  const deletable = canArchive && !ticket && hasAtLeastRole(effective, WorkspaceRole.MEMBER);

  const { data: manualRules = [] } = useManualRules(
    editable ? workspaceId : undefined,
    task.projectId,
  );
  const runRule = useRunRule(workspaceId, task.projectId);
  const createTask = useCreateTask(workspaceId);
  const updateTask = useUpdateTask(workspaceId);
  const deleteTask = useDeleteTask(workspaceId);

  const kind = kindOf(task);
  const done = task.status === TaskStatus.DONE;

  const addSubtask = () => {
    if (extras?.addSubtask) {
      extras.addSubtask();
      return;
    }
    requestSubtaskInput(task.id);
    onOpenTask(task.id);
  };

  const copyLink = () =>
    void navigator.clipboard.writeText(taskLink(task.id)).then(
      () => toast.success(`${ticket ? 'Ticket' : 'Task'} link copied`),
      () => toast.error('Could not copy the link'),
    );

  /*
   * Portalled to the body and anchored by a point-sized trigger where the
   * click landed — the pane's subtask menu does the same. Not modal: a
   * right-click on another row closes this one and opens that row's.
   */
  return createPortal(
    <DropdownMenu open modal={false} onOpenChange={(next) => !next && onClose()}>
      <DropdownMenuTrigger asChild>
        <span aria-hidden="true" style={{ position: 'fixed', left: target.x, top: target.y }} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="w-56"
        // Named for the task: Radix would name it after the empty trigger.
        aria-labelledby={undefined}
        aria-label={`Actions for "${task.title}"`}
        onCloseAutoFocus={(event) => {
          // The trigger is about to unmount; focus goes back to the row, unless
          // whatever the item opened — a dialog, the pane — has taken it.
          event.preventDefault();
          if (document.activeElement === document.body && target.opener?.isConnected) {
            target.opener.focus({ preventScroll: true });
          }
        }}
      >
        {editable && (
          <>
            <DropdownMenuItem
              disabled={createTask.isPending}
              onSelect={() => createTask.mutate(duplicateTaskPayload(task))}
            >
              <Copy />
              Duplicate task
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onFollowUp(task)}>
              <ListPlus />
              Create follow-up task
            </DropdownMenuItem>
            {/* An approval is answered in its pane, not ticked off. */}
            {kind !== TaskKind.APPROVAL && (
              <DropdownMenuItem
                onSelect={() =>
                  updateTask.mutate({
                    taskId: task.id,
                    payload: { status: done ? TaskStatus.TODO : TaskStatus.DONE },
                  })
                }
              >
                <CircleCheck />
                {done ? 'Mark incomplete' : completeLabel(kind, false)}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={addSubtask}>
              <ListTree />
              Add subtask
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <Repeat2 />
                Convert to
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                {TASK_KINDS.map((option) => (
                  <DropdownMenuItem
                    key={option}
                    disabled={kind === option}
                    onSelect={() =>
                      updateTask.mutate({ taskId: task.id, payload: { kind: option } })
                    }
                  >
                    {TASK_KIND_LABEL[option]}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            {manualRules.length > 0 && (
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                  <Zap />
                  Run rule
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="w-56">
                  {manualRules.map((rule) => (
                    <DropdownMenuItem
                      key={rule.id}
                      disabled={runRule.isPending}
                      onSelect={() => runRule.mutate({ rule, taskIds: [task.id] })}
                    >
                      {rule.label}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            )}
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem onSelect={() => onOpenTask(task.id)}>
          <Eye />
          Open {noun} details
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => window.open(taskLink(task.id), '_blank', 'noopener')}>
          <ExternalLink />
          Open in new tab
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={copyLink}>
          <Link2 />
          Copy {noun} link
        </DropdownMenuItem>
        {deletable && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              disabled={deleteTask.isPending}
              onSelect={() => deleteTask.mutate(task.id)}
            >
              <Trash2 />
              Delete task
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>,
    document.body,
  );
}
