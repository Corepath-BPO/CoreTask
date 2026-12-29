import {
  TASK_PRIORITIES,
  TASK_STATUSES,
  TICKET_PRIORITIES,
  TICKET_STATUSES,
  TaskStatus,
  WorkItemType,
  WorkspaceRole,
  hasAtLeastRole,
  type TaskPriority,
  type TicketPriority,
  type TicketStatus,
  TASK_KINDS,
  TASK_KIND_LABEL,
  TaskKind,
} from '@coretask/contracts';
import type {
  ProjectFieldMetadata,
  Task,
  TaskCustomFieldValue,
  TaskDetail,
  UpdateWorkItemPayload,
  WorkItemStateRef,
} from '@coretask/types';
import {
  ArchiveRestore,
  ArrowRightToLine,
  Calendar,
  ChevronRight,
  CircleCheck,
  CircleUserRound,
  Copy,
  CopyCheck,
  ExternalLink,
  Eye,
  Link2,
  ListChecks,
  ListPlus,
  Loader2,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Plus,
  Repeat2,
  Trash2,
  UserRound,
  Zap,
} from 'lucide-react';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';

import { IntegrationBadge } from '@/components/common/integration-badge';
import { OutOfOfficeHint } from '@/components/data-display/out-of-office';
import { PersonAvatar } from '@/components/data-display/person-avatar';
import {
  TaskPriorityBadge,
  TaskStatusBadge,
  TicketPriorityBadge,
  TicketStatusBadge,
} from '@/components/data-display/status-badge';
import { RichTextEditor } from '@/components/forms/rich-text-editor';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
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
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';
import { Skeleton } from '@/components/ui/skeleton';
import { TaskTagsField } from '@/features/tags/components/task-tags-field';
import { AttachmentPanel } from '@/features/attachments/components/attachment-panel';
import { useManualRules, useRunRule } from '@/features/automations/hooks/use-automations';
import { useAttachFiles } from '@/features/attachments/hooks/use-paste-to-attach';
import type { CommentComposerHandle } from '@/features/comments/components/comment-composer';
import { CommentThread } from '@/features/comments/components/comment-thread';
import { CollaboratorsRow } from '@/features/followers/components/collaborators-row';
import { CustomFieldCell } from '@/features/projects/components/cells/custom-field-cell';
import { FieldTypeIcon } from '@/features/projects/components/field-picker/field-type-icon';
import { TaskOtherFields } from '@/features/tasks/components/task-other-fields';
import { onlyAssignable } from '@/features/tasks/lib/assignable';
import {
  useFieldMetadata,
  useSetCustomFieldValue,
  useSubtasks,
} from '@/features/projects/hooks/use-project-views';
import { useProject } from '@/features/projects/hooks/use-projects';
import {
  conversationRoleForProjectItem,
  roleForProjectItem,
} from '@/features/projects/lib/project-access';
import {
  useMoveProjectWorkItem,
  useProjectWorkItem,
  useUpdateProjectWorkItem,
} from '@/features/work-items/hooks/use-project-work-items';
import {
  NoPriority,
  PriorityStateBadge,
  StateBadge,
} from '@/features/work-items/components/state-badge';
import { toWorkItemUpdate } from '@/features/work-items/lib/cell-payload';
import {
  priorityOptions,
  stateChoices,
  statusOptions,
  taskPriorityRef,
  taskStatusRef,
} from '@/features/work-items/lib/state-choices';
import { isTicketRow, toWorkItemRow } from '@/features/work-items/lib/work-item-row';
import { useTeams } from '@/features/teams/hooks/use-teams';
import { useWorkspaceMembers } from '@/features/workspaces/hooks/use-workspaces';
import { queryClient, queryKeys } from '@/lib/api/query-client';
import { usePanelFocus } from '@/lib/hooks/use-panel-focus';
import { toEditorHtml } from '@/lib/rich-text';
import { SHORTCUT_PRIORITY, useShortcutActions } from '@/lib/shortcuts/shortcut-registry';
import { textWidth } from '@/lib/text-width';
import {
  calendarDateFromNow,
  cn,
  daysUntil,
  formatDate,
  formatDue,
  formatDueDate,
  formatSchedule,
  isOverdue,
  percentage,
  type Schedule,
} from '@/lib/utils';
import { useCurrentUser } from '@/stores/auth.store';

import {
  useArchiveTask,
  useCreateTask,
  useDeleteTask,
  useMoveTaskToSection,
  useTaskDetail,
  useUpdateTask,
} from '../hooks/use-tasks';
import { useClearDuplicate } from '../hooks/use-task-duplicates';
import { FollowUpTaskDialog, type FollowUpSource } from './follow-up-task-dialog';
import { MarkDuplicateDialog } from './mark-duplicate-dialog';
import { completeLabel, kindOf } from '../lib/task-kinds';
import { duplicateTaskPayload } from '../lib/duplicate-task';
import { takeSubtaskInput } from '../lib/subtask-intent';
import { sortSubtasksByDue } from '../lib/subtask-order';
import { taskLink } from '../lib/task-link';

import { ApprovalDecision } from './approval-decision';
import { TaskDatePopover } from './task-date-popover';
import { AddToProjectPicker, OtherProjectRow, RemoveFromHomeButton } from './task-projects-field';
import { TaskRepeatControl } from './task-repeat';
import { TaskChecklists } from './task-checklists';
import { TaskTimeField } from './task-time-field';
import { DependenciesField, TaskLikeButton } from './task-relations';

const UNASSIGNED = '__unassigned__';
/* "No team" as a value the select can hold — Radix reads '' as nothing chosen. */
const NO_TEAM = '__no_team__';
const NO_SECTION = '__none__';

interface TaskDetailPanelProps {
  workspaceId: string | undefined;
  taskId: string | null;
  /** A comment the link named: the thread scrolls to it and lights it up. */
  linkedCommentId?: string | null | undefined;
  onClose: () => void;
  role: WorkspaceRole;
}

/**
 * Task detail, slid in from the right edge and edited in place: flush with the
 * window, internally scrollable, and the list stays visible and usable behind.
 *
 * Fields save on blur or on change rather than behind a Save button: a task
 * panel is a place you poke at one field at a time, and a form would make
 * every tweak a two-step transaction.
 */
export function TaskDetailPanel({
  workspaceId,
  taskId,
  linkedCommentId,
  onClose,
  role,
  projectId: pageProjectId,
  onOpenTask,
}: TaskDetailPanelProps & {
  /**
   * Known by the project pages; what lets the panel serve tickets too. A page
   * over many projects (My Tasks) leaves it out, and the task's own is used.
   */
  projectId?: string | undefined;
  /** Swaps the panel to another task — how a subtask opens from the menu. */
  onOpenTask?: ((taskId: string) => void) | undefined;
}) {
  const open = taskId !== null;

  /*
   * The last task shown, kept through the slide-out so the panel does not
   * empty mid-animation — the same render-adjust pattern as the portfolio
   * project panel.
   */
  const [lastId, setLastId] = useState<string | null>(null);
  if (taskId !== null && taskId !== lastId) setLastId(taskId);
  const shownId = taskId ?? lastId;

  /*
   * Two sources, one shape. The tasks endpoint refuses a ticket id outright,
   * so when it errors and the project is known, the shared work-item endpoint
   * answers instead — it serves both kinds. The subtasks come from the same
   * query the List's expander uses.
   */
  const taskQuery = useTaskDetail(workspaceId, shownId);
  const projectId = pageProjectId ?? taskQuery.data?.projectId ?? undefined;
  const wantFallback = Boolean(taskQuery.isError && projectId && shownId);
  // Fetched alongside, not only as the fallback: this is where the custom
  // field values live, for tasks and tickets alike.
  const workItemQuery = useProjectWorkItem(
    workspaceId,
    projectId && shownId ? projectId : '',
    projectId ? shownId : null,
  );
  const { data: fallbackSubtasks } = useSubtasks(
    workspaceId,
    projectId ?? '',
    shownId ?? '',
    wantFallback && Boolean(workItemQuery.data),
  );

  /* The project's field definitions and the value writer — the same pair the
     List's cells use, so a value edited here lands the same way. */
  const { data: metadata, isLoading: metadataLoading } = useFieldMetadata(
    projectId ? workspaceId : undefined,
    projectId ?? '',
  );
  const setFieldValue = useSetCustomFieldValue(workspaceId, projectId ?? '');
  const updateWorkItem = useUpdateProjectWorkItem(workspaceId, projectId ?? '');

  const workItemRow = workItemQuery.data ? toWorkItemRow(workItemQuery.data) : null;

  /*
   * The status and priority by the names the project uses, off the same work
   * item, and saved the way the List saves them: in this project, so a pick
   * from its list lands on a task that is only linked into it too.
   */
  const named: NamedState | 'loading' | undefined =
    workItemQuery.isLoading || metadataLoading
      ? 'loading'
      : workItemRow && workItemRow.workItem.type !== WorkItemType.TICKET
        ? {
            status: taskStatusRef(workItemRow),
            priority: taskPriorityRef(workItemRow),
            onSave: (payload) => updateWorkItem.mutate({ workItemId: workItemRow.id, payload }),
          }
        : undefined;

  const task: TaskDetail | undefined =
    taskQuery.data ??
    (workItemRow
      ? {
          ...workItemRow,
          subtasks: (fallbackSubtasks ?? []) as Task[],
          project: null,
          section: null,
          otherProjects: [],
          createdBy: null,
          duplicateOf: null,
          parentTicket: null,
        }
      : undefined);
  const isLoading = taskQuery.isLoading || (wantFallback && workItemQuery.isLoading);

  // The panel is not modal, but Escape should still put it away.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      // An Escape a Select or cell editor already answered was aimed at the
      // control, not the panel.
      if (event.defaultPrevented) return;
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const asideRef = useRef<HTMLElement>(null);
  usePanelFocus(asideRef, open);

  /*
   * Asana's expand: the same pane, given the whole window. Kept as a width
   * rather than a separate route so the URL, focus and scroll position all
   * carry across the toggle untouched.
   */
  const [expanded, setExpanded] = useState(false);

  const canEdit = hasAtLeastRole(role, WorkspaceRole.MEMBER);
  const updateTask = useUpdateTask(workspaceId);
  const completed = Boolean(task && !isTicketRow(task) && task.status === TaskStatus.DONE);

  /*
   * The toolbar's edge only draws once something has scrolled behind it —
   * a permanent line reads as a seam, one that appears says "there is more
   * up here". Same signal the List's frozen column uses.
   */
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [scrolled, setScrolled] = useState(false);

  // A new task reads from the top; the scroller outlives the keyed body. No
  // `setScrolled(false)` here — when this actually moves the pane, the scroll
  // event it fires resets the edge through the onScroll handler.
  useEffect(() => {
    scrollerRef.current?.scrollTo({ top: 0 });
  }, [shownId]);

  const copyLink = () => {
    // The open task lives in the URL — see the project pages — so the address
    // bar is the deep link.
    void navigator.clipboard.writeText(window.location.href).then(
      () => toast.success('Task link copied'),
      () => toast.error('Could not copy the link'),
    );
  };

  return (
    <aside
      ref={asideRef}
      tabIndex={-1}
      aria-label="Task details"
      inert={!open}
      className={cn(
        // `m-0` is load-bearing: this renders inside a page that stacks its
        // children with `space-y-*`, and Tailwind v4 hands every non-last child
        // a `margin-block-end`. On an element pinned to both `inset-y` edges a
        // bottom margin does not offset it, it *shortens* it, which left a gap
        // between the panel and the bottom of the window.
        'fixed inset-y-0 right-0 z-40 m-0 flex w-full flex-col border-l bg-card shadow-xl outline-none transition-[transform,max-width]',
        expanded ? 'max-w-full' : 'max-w-[42rem]',
        // Decelerate into place; leave quicker than arriving. The global
        // reduced-motion kill-switch already flattens these transitions.
        open ? 'translate-x-0 duration-300 ease-out' : 'translate-x-full duration-200 ease-in',
      )}
    >
      {/* Asana's pane top bar: the type chip and Mark complete on the left,
          the icon tail on the right. */}
      <div
        className={cn(
          'flex shrink-0 items-center gap-2 border-b px-3 py-2 transition-[border-color,box-shadow]',
          scrolled ? 'shadow-[0_1px_3px_rgba(0,0,0,0.08)]' : 'border-transparent',
        )}
      >
        {task && (
          <Badge variant="outline" className="text-xs">
            {isTicketRow(task) ? 'Ticket' : TASK_KIND_LABEL[kindOf(task)]}
          </Badge>
        )}
        {/* An approval is answered rather than ticked off. */}
        {task && !isTicketRow(task) && kindOf(task) === TaskKind.APPROVAL && (
          <ApprovalDecision
            status={task.approvalStatus}
            disabled={!canEdit || updateTask.isPending}
            onDecide={(approvalStatus) =>
              updateTask.mutate({ taskId: task.id, payload: { approvalStatus } })
            }
          />
        )}
        {/* The circle from the List rows, promoted to words. Tickets sit this
            out — "complete" is a different word in their vocabulary. */}
        {task && !isTicketRow(task) && kindOf(task) !== TaskKind.APPROVAL && (
          <Button
            variant="outline"
            size="sm"
            disabled={!canEdit || updateTask.isPending}
            aria-pressed={completed}
            onClick={() =>
              updateTask.mutate({
                taskId: task.id,
                payload: { status: completed ? TaskStatus.TODO : TaskStatus.DONE },
              })
            }
            className={cn(completed && 'border-success/40 text-success hover:text-success')}
          >
            <CircleCheck />
            {completeLabel(kindOf(task), completed)}
          </Button>
        )}
        <div className="ml-auto flex items-center gap-0.5">
          {/* Likes are a task's; a ticket's pane leaves the thumb out. */}
          {task && !isTicketRow(task) && (
            <TaskLikeButton workspaceId={workspaceId} taskId={task.id} />
          )}
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Copy link to this task"
            onClick={copyLink}
          >
            <Link2 />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-pressed={expanded}
            aria-label={expanded ? 'Collapse to side pane' : 'Expand to full screen'}
            title={expanded ? 'Collapse' : 'Full screen'}
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? <Minimize2 /> : <Maximize2 />}
          </Button>
          {task && (
            <TaskActionsMenu
              task={task}
              workspaceId={workspaceId}
              role={role}
              onCopyLink={copyLink}
              onOpenTask={onOpenTask}
              onClose={onClose}
            />
          )}
          <Button variant="ghost" size="icon-sm" aria-label="Close task details" onClick={onClose}>
            <ArrowRightToLine />
          </Button>
        </div>
      </div>

      <div
        ref={scrollerRef}
        onScroll={(event) => setScrolled(event.currentTarget.scrollTop > 0)}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        {task ? (
          /* `grid-cols-1` bounds the column at the pane's width. Left implicit it
             grows to the longest subtask title, which then never truncates and
             pushes every row's due date and assignee out of sight. */
          <div
            className={cn(
              'grid grid-cols-1 gap-4 px-6 py-5',
              expanded && 'mx-auto w-full max-w-3xl',
            )}
          >
            <TaskDetailBody
              key={task.id}
              task={task}
              workspaceId={workspaceId}
              role={role}
              onClose={onClose}
              onOpenTask={onOpenTask}
              linkedCommentId={linkedCommentId}
              active={open}
              metadata={metadata}
              customFieldValues={workItemRow?.customFieldValues}
              named={named}
              onSaveField={(fieldId, value) =>
                setFieldValue.mutate(
                  { taskId: task.id, fieldId, value },
                  {
                    /* The hook refreshes the List's query; the panel reads the
                       work item, which needs its own nudge. */
                    onSuccess: () => {
                      if (projectId) {
                        void queryClient.invalidateQueries({
                          queryKey: queryKeys.workItems.all(workspaceId as string, projectId),
                        });
                      }
                    },
                  },
                )
              }
            />
          </div>
        ) : !shownId ? null : isLoading ? (
          <TaskPanelSkeleton />
        ) : (
          <div className="grid justify-items-start gap-3 px-6 py-10">
            <p className="text-sm text-muted-foreground">
              Could not load this item. It may have been deleted, or the link may be wrong.
            </p>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  void taskQuery.refetch();
                  if (projectId) void workItemQuery.refetch();
                }}
              >
                Retry
              </Button>
              <Button variant="ghost" size="sm" onClick={onClose}>
                Close
              </Button>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}

/**
 * The panel's regions as grey boxes, in the body's own metrics — chips and
 * title, the field rows on their 110px gutter, description, subtasks — so the
 * real content lands where the boxes were. See TicketDetailSkeleton.
 */
function TaskPanelSkeleton() {
  return (
    <div role="status" aria-live="polite" className="grid gap-4 px-6 py-5">
      <span className="sr-only">Loading task</span>
      <div className="space-y-2">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-8 w-3/4" />
      </div>
      <div className="space-y-1.5">
        {Array.from({ length: 3 }, (_, index) => (
          <div key={index} className="grid grid-cols-[110px_1fr] items-center gap-2">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="h-8 w-44" />
          </div>
        ))}
      </div>
      <Skeleton className="h-16 w-full" />
      <div className="space-y-1.5">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-6 w-full" />
        <Skeleton className="h-6 w-full" />
      </div>
    </div>
  );
}

/** A project task's status and priority as the project names them, and how to change one. */
interface NamedState {
  status: WorkItemStateRef;
  priority: WorkItemStateRef;
  onSave: (payload: Pick<UpdateWorkItemPayload, 'statusId' | 'priorityId'>) => void;
}

interface TaskDetailBodyProps {
  task: TaskDetail;
  workspaceId: string | undefined;
  role: WorkspaceRole;
  onClose: () => void;
  onOpenTask?: ((taskId: string) => void) | undefined;
  /** The project's field definitions; absent where no project is known. */
  metadata?: ProjectFieldMetadata | undefined;
  /** This item's stored values, straight off the work-item record. */
  customFieldValues?: TaskCustomFieldValue[] | undefined;
  /**
   * Absent for a ticket and for a task in no project, which have the built-in
   * statuses and priorities. While it loads the rows say nothing: the built-in
   * name and list shown meanwhile would be the wrong ones.
   */
  named?: NamedState | 'loading' | undefined;
  onSaveField?: ((fieldId: string, value: Record<string, unknown>) => void) | undefined;
  /** False while the panel is slid away: it stays mounted, but its chords must not. */
  active?: boolean;
  /** A comment the link named, for the thread to scroll to. */
  linkedCommentId?: string | null | undefined;
}

function TaskDetailBody({
  task,
  workspaceId,
  role: workspaceRole,
  onClose,
  onOpenTask,
  metadata,
  customFieldValues,
  named,
  onSaveField,
  active = true,
  linkedCommentId,
}: TaskDetailBodyProps) {
  const { data: members } = useWorkspaceMembers(workspaceId);
  const { data: teams } = useTeams(workspaceId);
  const me = useCurrentUser();
  // Already cached by the board in the common case, so this is usually free.
  const { data: project } = useProject(workspaceId, task.projectId ?? '');
  /*
   * A task in a project is edited with the reader's standing *in that
   * project*, which caps the workspace role the caller passed. Reached from
   * My Tasks or the inbox, this is what keeps a viewer's panel read-only.
   */
  const role = roleForProjectItem(task.projectId, project, workspaceRole);
  // A project COMMENTER writes in the thread though the rest stays read-only.
  const commentRole = conversationRoleForProjectItem(task.projectId, project, workspaceRole);
  const updateTask = useUpdateTask(workspaceId);
  // Restore, for a deleted task opened here; deleting goes through `deleteTask`.
  const archiveTask = useArchiveTask(workspaceId);
  const deleteTask = useDeleteTask(workspaceId);
  const createTask = useCreateTask(workspaceId);
  const moveTask = useMoveTaskToSection(workspaceId);
  // The ticket routes: a ticket's edits 404 on the task endpoints.
  const updateWorkItem = useUpdateProjectWorkItem(workspaceId, task.projectId ?? '');
  const moveWorkItem = useMoveProjectWorkItem(workspaceId, task.projectId ?? '');

  const sections = project?.sections ?? [];

  const canEdit = hasAtLeastRole(role, WorkspaceRole.MEMBER);
  // Other people's logged time is a manager's to change; the task is any editor's.
  const canManage = hasAtLeastRole(role, WorkspaceRole.MANAGER);
  const ticket = isTicketRow(task);

  /*
   * What the thread, the files and the collaborators hang off. A ticket row
   * opened here keeps its ticket identity: its comments, attachments and
   * followers live on the ticket routes, and the task ones would 404.
   */
  const itemParent = useMemo(
    () =>
      ticket
        ? ({ kind: 'ticket', id: task.id } as const)
        : ({ kind: 'task', id: task.id } as const),
    [ticket, task.id],
  );

  // The same parent the AttachmentPanel below is given, so a pasted image and
  // a dropped one land in the same list — and, being pictures, in the text.
  const attachFiles = useAttachFiles(workspaceId, itemParent, canEdit);

  /* The project chip: the task endpoint embeds it; the work-item fallback
     does not, but the project query already has everything the chip shows. */
  // Multi-homing: the other projects the task is in, as the reader sees them.
  const otherProjects = task.otherProjects ?? [];

  const projectRef =
    task.project ??
    (project
      ? { id: project.id, name: project.name, key: project.key, color: project.color }
      : null);

  const [title, setTitle] = useState(task.title);
  /*
   * What the description last saved as, so a blur that changed nothing does
   * not write. Seeded in the editor's own shape: a plain-text description
   * from before the editor reads back as paragraphs, and comparing against
   * the raw stored text would save it on the very first blur.
   */
  const lastDescription = useRef<string | null>(toEditorHtml(task.description) || null);
  const [subtaskTitle, setSubtaskTitle] = useState('');
  const [addingSubtask, setAddingSubtask] = useState(false);
  /** Where a right-click landed, and on which subtask — Asana's row menu. */
  const [menu, setMenu] = useState<{ x: number; y: number; subtask: Task } | null>(null);
  // The task a follow-up is being written for, from the subtask menu.
  const [followUpFor, setFollowUpFor] = useState<FollowUpSource | null>(null);

  const focusOnMount = useCallback((node: HTMLInputElement | null) => node?.focus(), []);

  /*
   * A row menu's "Add subtask" opened the pane to write one. The input opens a
   * frame after the pane has taken focus for itself — opened sooner, that
   * focus would blur the empty input, and an empty input closes on blur.
   */
  useEffect(() => {
    if (!canEdit || !takeSubtaskInput(task.id)) return;
    requestAnimationFrame(() => setAddingSubtask(true));
  }, [canEdit, task.id]);

  const save = (payload: Parameters<typeof updateTask.mutate>[0]['payload']) => {
    if (!canEdit) return;
    if (ticket) {
      updateWorkItem.mutate({
        workItemId: task.id,
        payload: toWorkItemUpdate(payload as Record<string, unknown>),
      });
    } else {
      updateTask.mutate({ taskId: task.id, payload });
    }
  };

  const addSubtask = () => {
    const trimmed = subtaskTitle.trim();
    if (!trimmed) return;
    createTask.mutate(
      ticket
        ? { title: trimmed, parentTicketId: task.id }
        : { title: trimmed, parentTaskId: task.id },
      {
        // A ticket's lines come from the project's subtask list and its row's
        // counts, neither of which the task invalidation reaches.
        onSuccess: () => {
          if (!ticket || !projectRef) return;
          void queryClient.invalidateQueries({
            queryKey: queryKeys.projectViews.subtasks(workspaceId ?? '', projectRef.id, task.id),
          });
          void queryClient.invalidateQueries({
            queryKey: queryKeys.workItems.all(workspaceId ?? '', projectRef.id),
          });
        },
      },
    );
    setSubtaskTitle('');
  };

  const subtaskProgress = percentage(task.completedSubtaskCount, task.subtaskCount);

  const taskDone = !ticket && task.status === TaskStatus.DONE;

  /*
   * Display-first, as the List's due-date cell reads: the resting state is
   * "Tomorrow" in the app's own words — "Sep 1 – Sep 5, 3:00 PM" once a start
   * or a time is set — and the picker only exists while it is open.
   */
  const [dateOpen, setDateOpen] = useState(false);
  const dueDays = task.dueDate && !taskDone ? daysUntil(task.dueDate) : null;
  const dueLate = !taskDone && isOverdue(task);

  const [assigneeOpen, setAssigneeOpen] = useState(false);
  const composerRef = useRef<CommentComposerHandle>(null);

  const dueOn = (daysFromNow: number) =>
    save({ dueDate: calendarDateFromNow(daysFromNow), dueAt: null });

  /*
   * Asana's chords, for the task on screen. Registered above the list's own
   * handlers so Tab+A assigns this task rather than the rows behind it, and
   * only while the panel is actually open — it stays mounted while hidden.
   * `null` claims a chord this item cannot answer (a ticket is not completed
   * by a tick), so it does not fall through to the list either.
   */
  useShortcutActions(
    {
      assign: canEdit ? () => setAssigneeOpen(true) : null,
      assignToMe: canEdit && me ? () => save({ assigneeId: me.id }) : null,
      dueDate: canEdit ? () => setDateOpen(true) : null,
      dueToday: canEdit ? () => dueOn(0) : null,
      dueTomorrow: canEdit ? () => dueOn(1) : null,
      comment: () => composerRef.current?.focus(),
      subtask: canEdit ? () => setAddingSubtask(true) : null,
      toggleComplete:
        canEdit && !ticket
          ? () => save({ status: taskDone ? TaskStatus.TODO : TaskStatus.DONE })
          : null,
      archive:
        canEdit && !ticket && task.archivedAt === null
          ? () => deleteTask.mutate(task.id, { onSuccess: () => onClose() })
          : null,
    },
    { enabled: active, priority: SHORTCUT_PRIORITY.panel },
  );

  /*
   * The field-group gutter, sized to the longest field name — measured in the
   * label's own font and clamped, so "Did we place the Tenant?" reads whole
   * but one epic name cannot push every value off the pane. 30px covers the
   * type icon, its gap, and a little slack.
   */
  const fieldLabelWidth = useMemo(() => {
    const widest = (metadata?.customFields ?? []).reduce(
      (max, field) => Math.max(max, textWidth(field.name, '400 12px')),
      0,
    );
    return Math.min(240, Math.max(150, Math.ceil(widest) + 30));
  }, [metadata]);

  return (
    <>
      <header className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-1.5 pr-8">
          {projectRef && (
            <>
              <span
                aria-hidden="true"
                className="size-2.5 rounded-sm"
                style={{ backgroundColor: projectRef.color }}
              />
              <Badge variant="outline" className="font-mono text-[10px]">
                {projectRef.key}
              </Badge>
            </>
          )}
          {task.section && <Badge variant="muted">{task.section.name}</Badge>}
          {task.archivedAt && <Badge variant="destructive">Deleted</Badge>}
        </div>

        {task.parentTicket && (
          <p className="text-xs text-muted-foreground">
            Subtask of{' '}
            {onOpenTask ? (
              <button
                type="button"
                onClick={() => task.parentTicket && onOpenTask(task.parentTicket.id)}
                className="cursor-pointer font-medium text-foreground underline-offset-2 hover:underline"
              >
                {task.parentTicket.key} · {task.parentTicket.title}
              </button>
            ) : (
              <span className="font-medium text-foreground">
                {task.parentTicket.key} · {task.parentTicket.title}
              </span>
            )}
          </p>
        )}

        {/* Asana's trail back up: subtasks nest to any depth, so the way out
            of one is every task above it, the top-level task first. */}
        {(task.ancestors?.length ?? 0) > 0 && (
          <nav aria-label="Subtask of" className="text-xs text-muted-foreground">
            Subtask of{' '}
            {task.ancestors?.map((ancestor, index) => (
              <Fragment key={ancestor.id}>
                {index > 0 && (
                  <ChevronRight className="inline size-3 align-[-2px]" aria-hidden="true" />
                )}
                {onOpenTask ? (
                  <button
                    type="button"
                    onClick={() => onOpenTask(ancestor.id)}
                    className="cursor-pointer font-medium text-foreground underline-offset-2 hover:underline"
                  >
                    {ancestor.title}
                  </button>
                ) : (
                  <span className="font-medium text-foreground">{ancestor.title}</span>
                )}
              </Fragment>
            ))}
          </nav>
        )}

        {task.duplicateOf && (
          <DuplicateBanner
            workspaceId={workspaceId}
            taskId={task.id}
            original={task.duplicateOf}
            canEdit={canEdit}
            onOpenTask={onOpenTask}
          />
        )}

        <Input
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          onBlur={() => title.trim() && title !== task.title && save({ title: title.trim() })}
          disabled={!canEdit}
          aria-label="Task title"
          placeholder="Write a task name"
          className="mt-1 h-auto border-0 px-0 text-2xl font-semibold shadow-none focus-visible:ring-0"
        />
      </header>

      {/* Asana's field rows: the label on the left, the value beside it. */}
      <div className="space-y-0.5">
        <FieldRow label="Assignee">
          <Select
            value={task.assigneeId ?? UNASSIGNED}
            onValueChange={(value) => save({ assigneeId: value === UNASSIGNED ? null : value })}
            open={assigneeOpen}
            onOpenChange={setAssigneeOpen}
            disabled={!canEdit}
          >
            <SelectTrigger
              aria-label="Assignee"
              className="h-8 w-fit min-w-44 border-0 bg-transparent px-2 shadow-none hover:bg-muted"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={UNASSIGNED}>
                <span className="flex items-center gap-2 text-muted-foreground">
                  <CircleUserRound className="size-4" aria-hidden="true" />
                  No assignee
                </span>
              </SelectItem>
              {onlyAssignable(
                members,
                task.projectId ? metadata?.assignees : undefined,
                task.assigneeId,
              ).map((member) => (
                <SelectItem key={member.user.id} value={member.user.id}>
                  <span className="flex items-center gap-2">
                    <PersonAvatar
                      name={member.user.name}
                      avatarUrl={member.user.avatarUrl}
                      className="size-5"
                      fallbackClassName="text-[9px]"
                    />
                    {member.user.name}
                    <OutOfOfficeHint period={member.user.outOfOffice} />
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FieldRow>

        {/* The team responsible, which an automation can also set. Offered once
            the workspace has a team; a ticket's routes do not take one. */}
        {!ticket && ((teams?.length ?? 0) > 0 || task.team) && (
          <FieldRow label="Team">
            <Select
              value={task.teamId ?? NO_TEAM}
              onValueChange={(value) => save({ teamId: value === NO_TEAM ? null : value })}
              disabled={!canEdit}
            >
              <SelectTrigger
                aria-label="Team"
                className="h-8 w-fit min-w-44 border-0 bg-transparent px-2 shadow-none hover:bg-muted"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_TEAM}>
                  <span className="text-muted-foreground">No team</span>
                </SelectItem>
                {[
                  ...(teams ?? []),
                  // A team the list has not caught up with still shows by name.
                  ...(task.team && !(teams ?? []).some((team) => team.id === task.teamId)
                    ? [task.team]
                    : []),
                ].map((team) => (
                  <SelectItem key={team.id} value={team.id}>
                    <span className="flex items-center gap-2">
                      <span
                        aria-hidden="true"
                        className="size-2.5 rounded-full"
                        style={{ backgroundColor: team.color }}
                      />
                      {team.name}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </FieldRow>
        )}

        <FieldRow label="Due date">
          <TaskDatePopover
            schedule={task}
            onSave={(changes) => save(changes)}
            open={dateOpen}
            onOpenChange={setDateOpen}
            // A ticket's deadline is a day: no start date, no time of day.
            dateOnly={ticket}
            repeat={
              ticket
                ? undefined
                : { recurrence: task.recurrence, onChange: (recurrence) => save({ recurrence }) }
            }
          >
            <button
              type="button"
              onClick={() => setDateOpen(true)}
              disabled={!canEdit}
              aria-label="Due date"
              className={cn(
                'h-8 rounded-md px-2 text-left text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40',
                canEdit && 'cursor-pointer',
                !task.dueDate && 'text-muted-foreground',
                dueLate && 'text-destructive',
                !dueLate && (dueDays === 0 || dueDays === 1) && 'text-success',
              )}
            >
              {/* A finished task is never "3d overdue" — show the plain date. */}
              {task.dueDate ? formatSchedule(task, { done: taskDone }) : 'No due date'}
            </button>
          </TaskDatePopover>
        </FieldRow>

        {/* Asana's "Set to repeat". A ticket's deadline does not recur. */}
        {!ticket && (
          <FieldRow label="Repeats">
            <TaskRepeatControl
              recurrence={task.recurrence}
              disabled={!canEdit}
              onChange={(recurrence) => save({ recurrence })}
            />
          </FieldRow>
        )}

        {/* Asana's time tracking: logged time against the estimate. Tasks only
            — a ticket's effort is the queue's business. */}
        {!ticket && (
          <FieldRow label="Time">
            <TaskTimeField
              workspaceId={workspaceId}
              taskId={task.id}
              estimatedMinutes={task.estimatedMinutes}
              canEdit={canEdit}
              canManage={canManage}
              currentUserId={me?.id}
              onEstimate={(estimatedMinutes) => save({ estimatedMinutes })}
            />
          </FieldRow>
        )}

        {/* Status and priority, which Asana keeps as fields in the pane; here
            they are built in: a project task's by the project's own names, a
            ticket's and any other task's by the fixed ones. */}
        <FieldRow label="Status">
          {named === 'loading' ? (
            <Skeleton className="mx-2 h-5 w-20" />
          ) : named ? (
            <ChoiceSelect
              label="Status"
              {...stateChoices(statusOptions(metadata), named.status)}
              render={(status) => <StateBadge state={status} />}
              held={named.status}
              disabled={!canEdit}
              onChange={(statusId) => named.onSave({ statusId })}
            />
          ) : (
            <ChoiceSelect
              label="Status"
              options={(ticket ? TICKET_STATUSES : TASK_STATUSES).map((id) => ({ id }))}
              value={task.status}
              render={({ id }) =>
                ticket ? (
                  <TicketStatusBadge status={id as TicketStatus} />
                ) : (
                  <TaskStatusBadge status={id as TaskStatus} />
                )
              }
              held={{ id: task.status }}
              disabled={!canEdit}
              onChange={(status) => save({ status: status as TaskStatus })}
            />
          )}
        </FieldRow>

        <FieldRow label="Priority">
          {named === 'loading' ? (
            <Skeleton className="mx-2 h-5 w-20" />
          ) : named ? (
            <ChoiceSelect
              label="Priority"
              {...stateChoices(priorityOptions(metadata), named.priority)}
              render={(priority) => <PriorityStateBadge state={priority} none={<NoPriority />} />}
              held={named.priority}
              disabled={!canEdit}
              onChange={(priorityId) => named.onSave({ priorityId })}
            />
          ) : (
            <ChoiceSelect
              label="Priority"
              options={(ticket ? TICKET_PRIORITIES : TASK_PRIORITIES).map((id) => ({ id }))}
              value={task.priority}
              render={({ id }) =>
                id === 'NONE' ? (
                  <NoPriority />
                ) : ticket ? (
                  <TicketPriorityBadge priority={id as TicketPriority} />
                ) : (
                  <TaskPriorityBadge priority={id as TaskPriority} />
                )
              }
              held={{ id: task.priority }}
              disabled={!canEdit}
              onChange={(priority) => save({ priority: priority as TaskPriority })}
            />
          )}
        </FieldRow>

        {/* Dependencies are between tasks; tickets have none. */}
        {!ticket && (
          <FieldRow label="Dependencies">
            <DependenciesField
              workspaceId={workspaceId}
              taskId={task.id}
              canEdit={canEdit}
              onOpenTask={onOpenTask}
            />
          </FieldRow>
        )}

        {/* Tags are a task's; a ticket has its own vocabulary. */}
        {!ticket && (
          <FieldRow label="Tags">
            <TaskTagsField
              workspaceId={workspaceId}
              taskId={task.id}
              tags={task.tags ?? []}
              canEdit={canEdit}
            />
          </FieldRow>
        )}

        {(projectRef || (canEdit && !ticket)) && (
          <FieldRow label="Projects">
            <div className="flex min-w-0 flex-col items-start gap-1">
              {projectRef && (
                <div className="flex min-w-0 flex-wrap items-center gap-1">
                  <span className="flex items-center gap-1.5 rounded-md bg-muted px-2 py-1 text-sm">
                    <span
                      aria-hidden="true"
                      className="size-2.5 rounded-sm"
                      style={{ backgroundColor: projectRef.color }}
                    />
                    <span className="truncate">{projectRef.name}</span>
                  </span>

                  {/*
                    The keyboard path for moving a task between columns, in the
                    spot Asana hangs the section from the project chip. Board
                    cards are pointer-drag only, so without this, reordering
                    would be a gesture some users simply cannot perform.
                  */}
                  {sections.length > 0 && (
                    <Select
                      value={task.sectionId ?? NO_SECTION}
                      onValueChange={(value) => {
                        if (!canEdit) return;
                        const sectionId = value === NO_SECTION ? null : value;
                        if (ticket) {
                          moveWorkItem.mutate({
                            workItemId: task.id,
                            payload: { targetSectionId: sectionId },
                          });
                        } else {
                          moveTask.mutate({
                            taskId: task.id,
                            payload: { sectionId, afterTaskId: null },
                          });
                        }
                      }}
                      disabled={!canEdit || moveTask.isPending || moveWorkItem.isPending}
                    >
                      <SelectTrigger
                        aria-label="Section"
                        className="h-8 w-fit border-0 bg-transparent px-2 text-muted-foreground shadow-none hover:bg-muted"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={NO_SECTION}>No section</SelectItem>
                        {sections.map((section) => (
                          <SelectItem key={section.id} value={section.id}>
                            {section.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                  {canEdit && !ticket && otherProjects.length > 0 && (
                    <RemoveFromHomeButton
                      workspaceId={workspaceId}
                      taskId={task.id}
                      projectId={projectRef.id}
                      projectName={projectRef.name}
                    />
                  )}
                </div>
              )}
              {/* Multi-homing: the other projects it is in, each with its
                  own section, and a way to add another. */}
              {!ticket &&
                otherProjects.map((membership) => (
                  <OtherProjectRow
                    key={membership.project.id}
                    workspaceId={workspaceId}
                    taskId={task.id}
                    membership={membership}
                    canEdit={canEdit}
                  />
                ))}
              {canEdit && !ticket && !task.parentTaskId && (
                <AddToProjectPicker
                  workspaceId={workspaceId}
                  taskId={task.id}
                  excludeIds={[
                    ...(projectRef ? [projectRef.id] : []),
                    ...otherProjects.map((membership) => membership.project.id),
                  ]}
                />
              )}
            </div>
          </FieldRow>
        )}
      </div>

      {/* Asana's bordered field group. Status and Priority stay editable in
          place; the dates are records of what happened, not settings. */}
      {/* The project's own fields, as Asana lists them in the pane — the
          same definitions and editors the List's columns use, so a value set
          here is the value the grid shows. Nothing hardcoded: no custom
          fields, no box. Status and priority stay the grid's columns. */}
      {(metadata?.customFields.length ?? 0) > 0 && (
        <div className="rounded-md border border-border/60">
          {(metadata?.customFields ?? []).map((field) => (
            <GroupRow
              key={field.id}
              icon={<FieldTypeIcon type={field.type} className="size-3.5" />}
              label={field.name}
              labelWidth={fieldLabelWidth}
            >
              <div className="min-w-0 px-2 text-sm">
                <CustomFieldCell
                  field={field}
                  value={customFieldValues?.find((entry) => entry.customFieldId === field.id)}
                  metadata={metadata}
                  canEdit={canEdit && Boolean(onSaveField)}
                  taskTitle={task.title}
                  onSave={(payload) => onSaveField?.(field.id, payload)}
                />
              </div>
            </GroupRow>
          ))}
        </div>
      )}

      <TaskOtherFields workspaceId={workspaceId} taskId={task.id} />

      <section className="space-y-1">
        <h3 className="text-sm font-semibold">Description</h3>
        <RichTextEditor
          initialValue={task.description}
          editable={canEdit}
          placeholder={`What is this ${ticket ? 'Ticket' : 'task'} about?`}
          ariaLabel="Description"
          workspaceId={workspaceId}
          mentionables={members?.map((member) => member.user)}
          // A pasted screenshot becomes an attachment, as it did from the
          // textarea, and then a picture where it was pasted. Other files
          // stay in the attachments strip; text pastes stay the editor's.
          onFiles={(files, insertImage) =>
            attachFiles(files, (attachment) =>
              insertImage({ attachmentId: attachment.id, alt: attachment.filename }),
            )
          }
          onBlur={(html) => {
            if (html === lastDescription.current) return;
            lastDescription.current = html;
            save({ description: html });
          }}
        />
      </section>

      <Separator />

      <section className="space-y-1">
        <div className="flex items-center gap-2">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold">
            <ListChecks className="size-3.5" aria-hidden="true" />
            Subtasks
          </h3>
          {task.subtaskCount > 0 && (
            <span
              className="rounded bg-muted px-1.5 text-xs tabular-nums text-muted-foreground"
              title={`${subtaskProgress}% complete`}
            >
              {task.completedSubtaskCount}/{task.subtaskCount}
            </span>
          )}
          {canEdit && (
            <button
              type="button"
              onClick={() => setAddingSubtask(true)}
              aria-label="Add a subtask"
              className="cursor-pointer rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
            >
              <Plus className="size-4" aria-hidden="true" />
            </button>
          )}
        </div>

        <ul>
          {/* By due date, earliest first (`sortSubtasksByDue`); the API keeps
              the stored order for everything else that reads it. */}
          {sortSubtasksByDue(task.subtasks).map((subtask) => {
            const done = subtask.status === TaskStatus.DONE;
            return (
              <li
                key={subtask.id}
                onContextMenu={(event) => {
                  event.preventDefault();
                  setMenu({ x: event.clientX, y: event.clientY, subtask });
                }}
                // `group`: the row tail's empty-state buttons reveal on hover.
                className="group flex items-center gap-2 border-b border-border/60 px-1 py-1.5 last:border-0"
              >
                {/* Asana's circle check, doing what the checkbox did. */}
                <button
                  type="button"
                  disabled={!canEdit}
                  aria-pressed={done}
                  aria-label={`Mark "${subtask.title}" ${done ? 'incomplete' : 'complete'}`}
                  onClick={() =>
                    updateTask.mutate({
                      taskId: subtask.id,
                      payload: { status: done ? TaskStatus.TODO : TaskStatus.DONE },
                    })
                  }
                  className={cn(
                    'shrink-0 cursor-pointer rounded-full transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40',
                    done ? 'text-success' : 'text-muted-foreground hover:text-success',
                  )}
                >
                  <CircleCheck className="size-5" aria-hidden="true" />
                </button>
                {/* The name opens the subtask, as a row in Asana's pane does —
                    the way down to subtasks of its own. */}
                {onOpenTask ? (
                  <button
                    type="button"
                    onClick={() => onOpenTask(subtask.id)}
                    className={cn(
                      'min-w-0 flex-1 cursor-pointer truncate text-left text-sm underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40',
                      done && 'text-muted-foreground line-through decoration-muted-foreground/50',
                    )}
                  >
                    {subtask.title}
                  </button>
                ) : (
                  <span
                    className={cn(
                      'min-w-0 flex-1 truncate text-sm',
                      done && 'text-muted-foreground line-through decoration-muted-foreground/50',
                    )}
                  >
                    {subtask.title}
                  </span>
                )}
                {subtask.subtaskCount > 0 && (
                  <span
                    className="flex shrink-0 items-center gap-0.5 text-xs tabular-nums text-muted-foreground"
                    aria-label={`${subtask.completedSubtaskCount} of ${subtask.subtaskCount} subtasks done`}
                  >
                    <ListChecks className="size-3.5" aria-hidden="true" />
                    {subtask.completedSubtaskCount}/{subtask.subtaskCount}
                  </span>
                )}
                <SubtaskTail
                  subtask={subtask}
                  canEdit={canEdit}
                  members={members ?? []}
                  onSave={(payload) => updateTask.mutate({ taskId: subtask.id, payload })}
                />
              </li>
            );
          })}
        </ul>

        {canEdit &&
          (addingSubtask ? (
            <div className="flex items-center gap-2 pt-1">
              <Input
                ref={focusOnMount}
                value={subtaskTitle}
                onChange={(event) => setSubtaskTitle(event.target.value)}
                onKeyDown={(event) => {
                  // Enter adds and stays open, so the next title can follow.
                  if (event.key === 'Enter') addSubtask();
                  if (event.key === 'Escape') {
                    setSubtaskTitle('');
                    setAddingSubtask(false);
                  }
                }}
                onBlur={() => {
                  if (subtaskTitle.trim() === '') setAddingSubtask(false);
                }}
                placeholder="Write a subtask name"
                aria-label="New subtask"
                className="h-8"
              />
              {createTask.isPending && (
                <Loader2 className="size-4 animate-spin text-muted-foreground" aria-hidden="true" />
              )}
            </div>
          ) : (
            /* Asana's closed state: a quiet row that opens into the input. */
            <button
              type="button"
              onClick={() => setAddingSubtask(true)}
              className="cursor-pointer rounded px-1 py-1 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
            >
              Add subtask
            </button>
          ))}

        {followUpFor && (
          <FollowUpTaskDialog
            workspaceId={workspaceId}
            source={followUpFor}
            open
            onOpenChange={(open) => !open && setFollowUpFor(null)}
            onCreated={onOpenTask}
          />
        )}

        {/* Asana's right-click menu, portalled out of the transformed panel
            and anchored where the click landed. */}
        {menu &&
          createPortal(
            <DropdownMenu open onOpenChange={(next) => !next && setMenu(null)}>
              <DropdownMenuTrigger asChild>
                <span aria-hidden="true" style={{ position: 'fixed', left: menu.x, top: menu.y }} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-56">
                {canEdit && (
                  <DropdownMenuItem
                    onSelect={() =>
                      createTask.mutate({ title: menu.subtask.title, parentTaskId: task.id })
                    }
                  >
                    <Copy />
                    Duplicate subtask
                  </DropdownMenuItem>
                )}
                {canEdit && (
                  <DropdownMenuItem onSelect={() => setFollowUpFor(menu.subtask)}>
                    <ListPlus />
                    Create follow-up task
                  </DropdownMenuItem>
                )}
                {canEdit && (
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger>
                      <Repeat2 />
                      Convert to…
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent>
                      {TASK_KINDS.map((kind) => (
                        <DropdownMenuItem
                          key={kind}
                          disabled={kindOf(menu.subtask) === kind}
                          onSelect={() =>
                            updateTask.mutate({ taskId: menu.subtask.id, payload: { kind } })
                          }
                        >
                          {TASK_KIND_LABEL[kind]}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                )}
                <DropdownMenuSeparator />
                {onOpenTask && (
                  <DropdownMenuItem onSelect={() => onOpenTask(menu.subtask.id)}>
                    <Eye />
                    View subtask details
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem
                  onSelect={() => window.open(taskLink(menu.subtask.id), '_blank', 'noopener')}
                >
                  <ExternalLink />
                  Open in new tab
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() =>
                    void navigator.clipboard.writeText(taskLink(menu.subtask.id)).then(
                      () => toast.success('Subtask link copied'),
                      () => toast.error('Could not copy the link'),
                    )
                  }
                >
                  <Link2 />
                  Copy subtask link
                </DropdownMenuItem>
                {canEdit && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      variant="destructive"
                      onSelect={() => deleteTask.mutate(menu.subtask.id)}
                    >
                      <Trash2 />
                      Delete subtask
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>,
            document.body,
          )}
      </section>

      {/* Checklists live on tasks; a ticket's routes have none. */}
      {!ticket && <TaskChecklists workspaceId={workspaceId} taskId={task.id} canEdit={canEdit} />}

      <Separator />

      <footer className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>
          Created {formatDate(task.createdAt)}
          {task.createdBy ? ` by ${task.createdBy.name}` : ''}
          {task.createdBy?.isServiceAccount && <IntegrationBadge className="mx-1 align-middle" />}
          {task.completedAt ? ` · completed ${formatDueDate(task.completedAt)}` : ''}
        </span>

        {/* Tickets are deleted through their own endpoints, which this panel
            does not speak yet. Delete is the task route's reversible archive,
            so a deleted task opened here offers Restore. */}
        {canEdit && !ticket && (
          <Button
            variant={task.archivedAt ? 'outline' : 'ghost'}
            size="sm"
            className={cn(!task.archivedAt && 'text-destructive hover:text-destructive')}
            loading={archiveTask.isPending || deleteTask.isPending}
            onClick={() =>
              task.archivedAt
                ? archiveTask.mutate({ taskId: task.id, archived: true })
                : deleteTask.mutate(task.id, { onSuccess: () => onClose() })
            }
          >
            {task.archivedAt ? <ArchiveRestore /> : <Trash2 />}
            {task.archivedAt ? 'Restore' : 'Delete'}
          </Button>
        )}
      </footer>

      <Separator />

      {/* Asana keeps collaborators at the foot of the panel, above the thread
          they will be told about. The ticket-backed panel gets the same row
          keyed by the ticket's UUID. */}
      <CollaboratorsRow workspaceId={workspaceId} parent={itemParent} role={role} />

      <Separator />

      <AttachmentPanel
        workspaceId={workspaceId}
        parent={itemParent}
        canManageAny={hasAtLeastRole(role, WorkspaceRole.MANAGER)}
      />

      <Separator />

      <CommentThread
        workspaceId={workspaceId}
        parent={itemParent}
        role={role}
        commentRole={commentRole}
        composerRef={composerRef}
        focusCommentId={linkedCommentId ?? null}
        // Where a copied link lands: the project's List when the task has a
        // project, My Tasks otherwise — the same places a notification opens.
        permalink={(commentId) =>
          ticket && task.workItem.details.kind === 'TICKET'
            ? `/tickets?ticket=${task.workItem.details.key}&comment=${commentId}`
            : task.projectId
              ? `/projects/${task.projectId}/list?task=${task.id}&comment=${commentId}`
              : `/my-tasks?task=${task.id}&comment=${commentId}`
        }
      />
    </>
  );
}

/** Asana's field row: a muted label on the left, the value beside it. */
function FieldRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[110px_1fr] items-center gap-2">
      <span className="text-xs text-muted-foreground">{label}</span>
      <div className="flex min-w-0 items-center">{children}</div>
    </div>
  );
}

/** The pane's Status or Priority: the value as a badge, and a list to change it from. */
function ChoiceSelect<T extends { id: string }>({
  label,
  options,
  value,
  held,
  render,
  disabled,
  onChange,
}: {
  label: string;
  options: T[];
  /** The id of the option the task holds. */
  value: string;
  /** What it holds, drawn as the task has it rather than as the list does. */
  held: T;
  render: (option: T) => React.ReactNode;
  disabled: boolean;
  onChange: (id: string) => void;
}) {
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger
        aria-label={label}
        className="h-8 w-fit min-w-32 border-0 bg-transparent px-2 shadow-none hover:bg-muted"
      >
        <SelectValue>{render(held)}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.id} value={option.id}>
            {render(option)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * The right edge of a subtask row — Asana's tail: the due date and assignee
 * (by name) where they are set, dashed ghost buttons where they are not. The
 * ghosts only surface while the row is hovered or holds focus, so an
 * unscheduled list reads as a list of names rather than a wall of empty controls.
 */
export function SubtaskTail({
  subtask,
  canEdit,
  members,
  onSave,
}: {
  subtask: Task;
  canEdit: boolean;
  members: { user: { id: string; name: string; avatarUrl: string | null } }[];
  onSave: (payload: Partial<Schedule> | { assigneeId: string | null }) => void;
}) {
  const [editingDate, setEditingDate] = useState(false);
  const [pickingAssignee, setPickingAssignee] = useState(false);

  const done = subtask.status === TaskStatus.DONE;
  const days = subtask.dueDate && !done ? daysUntil(subtask.dueDate) : null;
  const late = !done && isOverdue(subtask);

  const ghost =
    'flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full border border-dashed border-muted-foreground/40 text-muted-foreground opacity-0 transition-opacity hover:border-foreground hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40 group-hover:opacity-100';

  return (
    <span className="flex shrink-0 items-center gap-1.5">
      <TaskDatePopover
        schedule={subtask}
        onSave={onSave}
        open={editingDate}
        onOpenChange={setEditingDate}
        align="end"
      >
        {subtask.dueDate ? (
          <button
            type="button"
            disabled={!canEdit}
            onClick={() => setEditingDate(true)}
            aria-label={`Due date for "${subtask.title}"`}
            className={cn(
              'shrink-0 rounded px-1 text-xs focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40',
              canEdit && 'cursor-pointer hover:bg-muted',
              late
                ? 'text-destructive'
                : days === 0 || days === 1
                  ? 'text-success'
                  : 'text-muted-foreground',
            )}
          >
            {formatDue(subtask, { done })}
          </button>
        ) : canEdit ? (
          <button
            type="button"
            onClick={() => setEditingDate(true)}
            aria-label={`Set a due date for "${subtask.title}"`}
            className={ghost}
          >
            <Calendar className="size-3.5" aria-hidden="true" />
          </button>
        ) : null}
      </TaskDatePopover>

      {pickingAssignee ? (
        <Select
          open
          value={subtask.assigneeId ?? UNASSIGNED}
          onValueChange={(value) => {
            const next = value === UNASSIGNED ? null : value;
            if (next !== (subtask.assigneeId ?? null)) onSave({ assigneeId: next });
            setPickingAssignee(false);
          }}
          onOpenChange={(next) => !next && setPickingAssignee(false)}
        >
          <SelectTrigger
            aria-label={`Assignee for "${subtask.title}"`}
            className="h-6 w-fit px-1.5 text-xs"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={UNASSIGNED}>
              <span className="flex items-center gap-2 text-muted-foreground">
                <CircleUserRound className="size-4" aria-hidden="true" />
                No assignee
              </span>
            </SelectItem>
            {members.map((member) => (
              <SelectItem key={member.user.id} value={member.user.id}>
                <span className="flex items-center gap-2">
                  <PersonAvatar
                    name={member.user.name}
                    avatarUrl={member.user.avatarUrl}
                    className="size-5"
                    fallbackClassName="text-[9px]"
                  />
                  {member.user.name}
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : subtask.assignee ? (
        <button
          type="button"
          disabled={!canEdit}
          onClick={() => setPickingAssignee(true)}
          aria-label={`Assignee for "${subtask.title}": ${subtask.assignee.name}`}
          className={cn(
            'flex shrink-0 items-center gap-1.5 rounded-full py-0.5 pl-0.5 pr-2 text-xs text-muted-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40',
            canEdit && 'cursor-pointer hover:bg-muted hover:text-foreground',
          )}
        >
          <PersonAvatar
            name={subtask.assignee.name}
            avatarUrl={subtask.assignee.avatarUrl}
            className="size-5"
            fallbackClassName="text-[9px]"
          />
          {/* Spelled out, not left to the avatar: whose step this is has to be
              readable before anyone reaches for the check mark. */}
          <span className="max-w-24 truncate sm:max-w-40" title={subtask.assignee.name}>
            {subtask.assignee.name}
          </span>
        </button>
      ) : canEdit ? (
        <button
          type="button"
          onClick={() => setPickingAssignee(true)}
          aria-label={`Assign "${subtask.title}"`}
          className={ghost}
        >
          <UserRound className="size-3.5" aria-hidden="true" />
        </button>
      ) : null}
    </span>
  );
}

/**
 * One line of the bordered field group — icon, label, value.
 *
 * `group` is load-bearing: the cells' `EmptyCell` placeholder only reveals on
 * `group-hover`, so without it every unset field is an invisible blank strip.
 * The label gutter is measured by the caller — see `fieldLabelWidth` — so a
 * name like "Did we place the Tenant?" reads whole instead of clipping at a
 * width picked before anyone typed it.
 */
function GroupRow({
  icon,
  label,
  labelWidth,
  children,
}: {
  icon: React.ReactNode;
  label: string;
  labelWidth: number;
  children: React.ReactNode;
}) {
  return (
    <div
      style={{ gridTemplateColumns: `${labelWidth}px 1fr` }}
      className="group grid items-center border-b border-border/60 px-3 py-1.5 last:border-0"
    >
      <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground" title={label}>
        {icon}
        <span className="truncate">{label}</span>
      </span>
      <div className="flex min-w-0 items-center">{children}</div>
    </div>
  );
}

/**
 * The pane's "…" menu — Asana's More actions, trimmed to what this app can
 * actually do.
 */
function TaskActionsMenu({
  task,
  workspaceId,
  role,
  onCopyLink,
  onOpenTask,
  onClose,
}: {
  task: TaskDetail;
  workspaceId: string | undefined;
  role: WorkspaceRole;
  onCopyLink: () => void;
  onOpenTask?: ((taskId: string) => void) | undefined;
  onClose: () => void;
}) {
  const createTask = useCreateTask(workspaceId);
  const deleteTask = useDeleteTask(workspaceId);
  const { data: project } = useProject(workspaceId, task.projectId ?? '');
  // The same project cap the body applies — a viewer's menu offers no edits.
  const effective = roleForProjectItem(task.projectId, project, role);
  const ticket = isTicketRow(task);
  const canEdit = hasAtLeastRole(effective, WorkspaceRole.MEMBER);
  // Asana's "Run rule": the project's live manual rules, for anyone who can edit.
  const { data: manualRules = [] } = useManualRules(
    canEdit && !ticket ? workspaceId : undefined,
    task.projectId,
  );
  const runRule = useRunRule(workspaceId, task.projectId);
  const [followUpOpen, setFollowUpOpen] = useState(false);
  const [duplicateOpen, setDuplicateOpen] = useState(false);
  const convert = useUpdateTask(workspaceId);

  // The same copy the row menu makes, opened here so it can be edited at once.
  const duplicate = () =>
    createTask.mutate(duplicateTaskPayload(task), {
      onSuccess: (created) => onOpenTask?.(created.id),
    });

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label="More actions for this task">
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          {canEdit && !ticket && (
            <DropdownMenuItem onSelect={duplicate} disabled={createTask.isPending}>
              <Copy />
              Duplicate task
            </DropdownMenuItem>
          )}
          {canEdit && !ticket && (
            <DropdownMenuItem onSelect={() => setFollowUpOpen(true)}>
              <ListPlus />
              Create follow-up task
            </DropdownMenuItem>
          )}
          {canEdit && !ticket && !task.duplicateOf && (
            <DropdownMenuItem onSelect={() => setDuplicateOpen(true)}>
              <CopyCheck />
              Mark as duplicate…
            </DropdownMenuItem>
          )}
          {canEdit && !ticket && (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <Repeat2 />
                Convert to…
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                {TASK_KINDS.map((kind) => (
                  <DropdownMenuItem
                    key={kind}
                    disabled={kindOf(task) === kind}
                    onSelect={() => convert.mutate({ taskId: task.id, payload: { kind } })}
                  >
                    {TASK_KIND_LABEL[kind]}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          )}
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
          <DropdownMenuItem onSelect={onCopyLink}>
            <Link2 />
            Copy {ticket ? 'ticket' : 'task'} link
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => window.open(window.location.href, '_blank', 'noopener')}
          >
            <ExternalLink />
            Open in new tab
          </DropdownMenuItem>
          {canEdit && !ticket && !task.archivedAt && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                onSelect={() => deleteTask.mutate(task.id, { onSuccess: () => onClose() })}
              >
                <Trash2 />
                Delete task
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {duplicateOpen && (
        <MarkDuplicateDialog
          workspaceId={workspaceId}
          taskId={task.id}
          onOpenChange={setDuplicateOpen}
        />
      )}
      <FollowUpTaskDialog
        workspaceId={workspaceId}
        source={task}
        open={followUpOpen}
        onOpenChange={setFollowUpOpen}
        onCreated={onOpenTask}
      />
    </>
  );
}

/** "This task is a duplicate of …", with the original a click away and an undo. */
function DuplicateBanner({
  workspaceId,
  taskId,
  original,
  canEdit,
  onOpenTask,
}: {
  workspaceId: string | undefined;
  taskId: string;
  original: { id: string; title: string };
  canEdit: boolean;
  onOpenTask?: ((taskId: string) => void) | undefined;
}) {
  const clear = useClearDuplicate(workspaceId, taskId);
  return (
    <div
      role="note"
      className="mt-2 flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/50 px-3 py-2 text-sm"
    >
      <CopyCheck className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span>
        This task is a duplicate of{' '}
        {onOpenTask ? (
          <button
            type="button"
            onClick={() => onOpenTask(original.id)}
            className="font-medium underline-offset-2 hover:underline"
          >
            {original.title}
          </button>
        ) : (
          <span className="font-medium">{original.title}</span>
        )}
        .
      </span>
      {canEdit && (
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto h-7"
          disabled={clear.isPending}
          onClick={() => clear.mutate()}
        >
          Undo
        </Button>
      )}
    </div>
  );
}
