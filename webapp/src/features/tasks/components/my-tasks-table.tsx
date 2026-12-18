import {
  MY_TASKS_BUCKETS,
  MY_TASKS_BUCKET_LABEL,
  MyTasksBucket,
  ProjectVisibility,
  TaskStatus,
} from '@coretask/contracts';
import type { Project, Task, UpdateTaskPayload, UserRef } from '@coretask/types';
import { useDraggable, useDroppable } from '@dnd-kit/core';
import {
  Building2,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  ListTree,
  Lock,
} from 'lucide-react';
import { useState } from 'react';

import { PersonAvatar } from '@/components/data-display/person-avatar';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { CellButton } from '@/features/projects/components/cells/editable-cell';
import { useMediaQuery } from '@/lib/hooks/use-media-query';
import { cn, formatDueDay, isOverdue } from '@/lib/utils';
import { useCurrentUser } from '@/stores/auth.store';

import { useTaskSubtasks } from '../hooks/use-tasks';
import { useTaskRowMenu } from '../lib/task-row-menu-context';

import { MoveToSectionMenu, ParentNote } from './my-tasks-parts';
import { TaskDatePopover } from './task-date-popover';

const COLUMNS = [
  { label: 'Name', width: '24rem' },
  { label: 'Due date', width: '9rem' },
  { label: 'Collaborators', width: '9rem' },
  { label: 'Projects', width: '15rem' },
  { label: 'Task visibility', width: '12rem' },
] as const;

/**
 * Below Tailwind's `sm`, the name fills the screen and a Due date column would
 * start past its edge. There the date sits under the name instead.
 */
const PHONE = '(max-width: 639.98px)';
const PHONE_COLUMNS = COLUMNS.filter((column) => column.label !== 'Due date');

const columnCount = (phone: boolean) => (phone ? PHONE_COLUMNS : COLUMNS).length;

const INDENT_REM = 1.75;
/** Faces a Collaborators cell shows before "+2". */
const FACES = 3;

/** Asana's cell grid: a rule after every column but the last. */
const CELL = 'border-r border-border/60 px-2 py-1 align-middle last:border-r-0';
/**
 * The name stays put while the other columns scroll under it. Only from `sm`:
 * on a phone it would cover the columns it is there to label.
 */
const NAME_CELL = 'bg-background sm:sticky sm:left-0 sm:z-10';

const isFinished = (task: Task) =>
  task.status === TaskStatus.DONE || task.status === TaskStatus.CANCELLED;

/** What every row needs, however deep it sits. */
interface RowContext {
  workspaceId: string | undefined;
  workspaceName: string;
  canEdit: boolean;
  /** The date goes under the name, and there is no Due date column. */
  phone: boolean;
  projectById: ReadonlyMap<string, Project>;
  onOpen: (taskId: string) => void;
  onMove: (taskId: string, bucket: MyTasksBucket) => void;
  onUpdate: (taskId: string, payload: UpdateTaskPayload) => void;
}

/**
 * My Tasks as Asana's table: one grid for all four sections, so a date sits
 * under "Due date" whichever section its task is in.
 *
 * Every row is the reader's own. A task's subtasks, which other people may
 * have, are read and shown only when its arrow is clicked.
 */
export function MyTasksTable({
  buckets,
  collapsed,
  onToggle,
  shown,
  onShowMore,
  ...rest
}: Omit<RowContext, 'phone'> & {
  buckets: ReadonlyMap<MyTasksBucket, Task[]>;
  collapsed: ReadonlySet<MyTasksBucket>;
  onToggle: (bucket: MyTasksBucket) => void;
  /** How many rows a section draws. */
  shown: (bucket: MyTasksBucket) => number;
  onShowMore: (bucket: MyTasksBucket) => void;
}) {
  const phone = useMediaQuery(PHONE);
  const columns = phone ? PHONE_COLUMNS : COLUMNS;
  const context: RowContext = { ...rest, phone };

  return (
    /* Positioned, so the rows' `sr-only` text stays inside it and cannot widen the page. */
    <div className="relative overflow-x-auto">
      <table
        aria-label="My tasks"
        className={cn(
          'w-full table-fixed border-separate border-spacing-0 text-sm',
          // The fixed columns plus a name of 24rem, or one that fits a phone.
          phone ? 'min-w-[56rem]' : 'min-w-[69rem]',
        )}
      >
        <colgroup>
          {columns.map((column, index) => (
            // The name takes whatever width is left over.
            <col key={column.label} style={index === 0 ? undefined : { width: column.width }} />
          ))}
        </colgroup>
        <thead>
          <tr>
            {columns.map((column, index) => (
              <th
                key={column.label}
                scope="col"
                className={cn(
                  CELL,
                  'border-y border-border/60 py-2 text-left text-xs font-medium text-muted-foreground',
                  index === 0 && NAME_CELL,
                )}
              >
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        {MY_TASKS_BUCKETS.map((bucket) => (
          <BucketRows
            key={bucket}
            bucket={bucket}
            tasks={buckets.get(bucket) ?? []}
            collapsed={collapsed.has(bucket)}
            onToggle={() => onToggle(bucket)}
            limit={shown(bucket)}
            onShowMore={() => onShowMore(bucket)}
            context={context}
          />
        ))}
      </table>
    </div>
  );
}

/** One section: its heading, then its tasks. Drop a task anywhere on it. */
function BucketRows({
  bucket,
  tasks,
  collapsed,
  onToggle,
  limit,
  onShowMore,
  context,
}: {
  bucket: MyTasksBucket;
  tasks: Task[];
  collapsed: boolean;
  onToggle: () => void;
  limit: number;
  onShowMore: () => void;
  context: RowContext;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `bucket:${bucket}`, data: { bucket } });
  const label = MY_TASKS_BUCKET_LABEL[bucket];

  return (
    <tbody
      ref={setNodeRef}
      aria-label={label}
      className={cn('transition-colors', isOver && 'bg-primary/5 ring-1 ring-primary/30')}
    >
      <tr>
        <th
          scope="rowgroup"
          colSpan={columnCount(context.phone)}
          className="border-b border-border/60 px-1 pb-2 pt-5 text-left font-normal"
        >
          <span className="sticky left-1 inline-flex items-center gap-1.5">
            <button
              type="button"
              onClick={onToggle}
              aria-expanded={!collapsed}
              className="flex cursor-pointer items-center gap-1.5 rounded text-base font-semibold focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
            >
              {collapsed ? (
                <ChevronRight className="size-4 text-muted-foreground" aria-hidden="true" />
              ) : (
                <ChevronDown className="size-4 text-muted-foreground" aria-hidden="true" />
              )}
              {label}
            </button>
            <span className="rounded-full bg-muted px-1.5 text-xs text-muted-foreground">
              {tasks.length}
            </span>
          </span>
        </th>
      </tr>

      {!collapsed && tasks.length === 0 && (
        <FullRow phone={context.phone}>
          <span className="text-muted-foreground">
            {bucket === MyTasksBucket.RECENTLY_ASSIGNED
              ? 'Nothing new. Tasks assigned to you land here first.'
              : 'Drag tasks here.'}
          </span>
        </FullRow>
      )}
      {!collapsed &&
        tasks
          .slice(0, limit)
          .map((task) => <TaskRows key={task.id} task={task} bucket={bucket} context={context} />)}
      {!collapsed && tasks.length > limit && (
        <FullRow phone={context.phone}>
          <Button variant="ghost" size="sm" onClick={onShowMore}>
            Show more ({(tasks.length - limit).toLocaleString()} left)
          </Button>
        </FullRow>
      )}
    </tbody>
  );
}

/** A row that says something rather than holding a task. */
function FullRow({
  children,
  phone,
  depth = 0,
}: {
  children: React.ReactNode;
  phone: boolean;
  depth?: number;
}) {
  return (
    <tr>
      <td
        colSpan={columnCount(phone)}
        className="border-b border-border/60 px-3 py-2"
        style={depth > 0 ? { paddingLeft: `${depth * INDENT_REM + 2.25}rem` } : undefined}
      >
        <span className="sticky left-3">{children}</span>
      </td>
    </tr>
  );
}

/** A task and, once its arrow is clicked, its subtasks — to any depth. */
function TaskRows({
  task,
  bucket,
  depth = 0,
  context,
}: {
  task: Task;
  bucket: MyTasksBucket;
  depth?: number;
  context: RowContext;
}) {
  const [expanded, setExpanded] = useState(false);
  const [showFinished, setShowFinished] = useState(false);
  const {
    data: subtasks,
    isLoading,
    isError,
  } = useTaskSubtasks(context.workspaceId, task.id, expanded);

  const open = (subtasks ?? []).filter((subtask) => !isFinished(subtask));
  const finished = (subtasks ?? []).filter(isFinished);
  const below = depth + 1;
  const rowsOf = (tasks: Task[]) =>
    tasks.map((subtask) => (
      <TaskRows key={subtask.id} task={subtask} bucket={bucket} depth={below} context={context} />
    ));

  return (
    <>
      <TaskTableRow
        task={task}
        bucket={bucket}
        depth={depth}
        context={context}
        expanded={task.subtaskCount > 0 ? expanded : undefined}
        onToggle={() => setExpanded((now) => !now)}
      />
      {expanded && isLoading && (
        <FullRow phone={context.phone} depth={below}>
          <Skeleton className="h-4 w-48" />
        </FullRow>
      )}
      {expanded && isError && (
        <FullRow phone={context.phone} depth={below}>
          <span className="text-xs text-destructive">Could not load these subtasks.</span>
        </FullRow>
      )}
      {expanded && rowsOf(open)}
      {expanded && finished.length > 0 && (
        <FullRow phone={context.phone} depth={below}>
          <button
            type="button"
            aria-expanded={showFinished}
            onClick={() => setShowFinished((now) => !now)}
            className="cursor-pointer rounded text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
          >
            {showFinished ? 'Hide' : 'Show'} {finished.length} completed
          </button>
        </FullRow>
      )}
      {expanded && showFinished && rowsOf(finished)}
    </>
  );
}

function TaskTableRow({
  task,
  bucket,
  depth,
  context,
  expanded,
  onToggle,
}: {
  task: Task;
  bucket: MyTasksBucket;
  depth: number;
  context: RowContext;
  /** Absent when it has no subtasks to show. */
  expanded: boolean | undefined;
  onToggle: () => void;
}) {
  const { workspaceName, canEdit, phone, projectById, onOpen, onMove, onUpdate } = context;
  const me = useCurrentUser();
  const openMenu = useTaskRowMenu();
  // A subtask sits under its task here; only a row of its own has a section.
  const placed = depth === 0;
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: placed ? task.id : `subtask:${task.id}`,
    disabled: !placed,
  });
  const done = task.status === TaskStatus.DONE;
  const project = task.projectId ? projectById.get(task.projectId) : undefined;
  const due = (
    <DueCell
      task={task}
      canEdit={canEdit}
      onSave={(payload) => onUpdate(task.id, payload)}
      className={phone ? 'w-auto text-xs text-muted-foreground' : undefined}
    />
  );
  const parent = placed ? task.parent : undefined;

  return (
    <tr
      ref={setNodeRef}
      onContextMenu={openMenu ? (event) => openMenu(event, task) : undefined}
      className={cn(
        'group [&>*]:border-b [&>*]:border-b-border/60 hover:[&>*]:bg-muted',
        isDragging && 'opacity-40',
      )}
    >
      <th
        scope="row"
        className={cn(CELL, NAME_CELL, 'text-left font-normal')}
        style={depth > 0 ? { paddingLeft: `${depth * INDENT_REM + 0.5}rem` } : undefined}
      >
        <div className="flex items-center gap-2">
          {expanded === undefined ? (
            <span className="size-5 shrink-0" aria-hidden="true" />
          ) : (
            <button
              type="button"
              onClick={onToggle}
              aria-expanded={expanded}
              aria-label={`Subtasks of "${task.title}"`}
              className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
            >
              {expanded ? (
                <ChevronDown className="size-4" aria-hidden="true" />
              ) : (
                <ChevronRight className="size-4" aria-hidden="true" />
              )}
            </button>
          )}
          <button
            type="button"
            disabled={!canEdit}
            aria-pressed={done}
            aria-label={`Mark "${task.title}" ${done ? 'incomplete' : 'complete'}`}
            onClick={() => onUpdate(task.id, { status: done ? TaskStatus.TODO : TaskStatus.DONE })}
            className={cn(
              'shrink-0 cursor-pointer rounded-full transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40',
              done ? 'text-success' : 'text-muted-foreground hover:text-success',
            )}
          >
            <CircleCheck className="size-5" aria-hidden="true" />
          </button>
          <button
            type="button"
            {...(placed ? { ...listeners, ...attributes } : {})}
            onClick={() => onOpen(task.id)}
            title={task.title}
            className="flex min-w-0 flex-1 cursor-pointer items-baseline gap-2 py-1 text-left focus-visible:underline focus-visible:outline-none"
          >
            <span className={cn('truncate', done && 'text-muted-foreground line-through')}>
              {task.title}
            </span>
            {task.subtaskCount > 0 && (
              <span className="inline-flex shrink-0 items-center gap-1 self-center text-xs tabular-nums text-muted-foreground">
                <span aria-hidden="true">
                  {task.completedSubtaskCount}/{task.subtaskCount}
                </span>
                <ListTree className="size-3.5" aria-hidden="true" />
                <span className="sr-only">
                  , {task.completedSubtaskCount} of {task.subtaskCount} subtasks done
                </span>
              </span>
            )}
            {parent && !phone && (
              <ParentNote title={parent.title} className="max-w-[45%] shrink-0" />
            )}
          </button>
          {/* Whose step it is: under the reader's own task it may be anyone's. */}
          {!placed && task.assignee && (
            <PersonAvatar
              name={task.assignee.name}
              avatarUrl={task.assignee.avatarUrl}
              className="size-6"
              fallbackClassName="text-[10px]"
              title={`Assigned to ${task.assignee.name}`}
            />
          )}
          {placed && (
            <MoveToSectionMenu
              title={task.title}
              bucket={bucket}
              onMove={(next) => onMove(task.id, next)}
            />
          )}
        </div>
        {/* Lined up with the title, past the arrow and the tick. */}
        {phone && (task.dueDate || parent) && (
          <div className="flex items-center gap-1 pb-1 pl-[3.25rem]">
            {task.dueDate && <div className="shrink-0">{due}</div>}
            {parent && <ParentNote title={parent.title} className="min-w-0 px-1" />}
          </div>
        )}
      </th>
      {!phone && <td className={CELL}>{due}</td>}
      <td className={CELL}>
        <Faces people={(task.collaborators ?? []).filter((person) => person.id !== me?.id)} />
      </td>
      <td className={CELL}>
        {project && (
          <span className="inline-flex max-w-full items-center gap-1.5 rounded-md bg-muted px-2 py-1 group-hover:bg-background">
            <span
              className="size-2.5 shrink-0 rounded-[3px]"
              style={{ backgroundColor: project.color }}
              aria-hidden="true"
            />
            <span className="truncate" title={project.name}>
              {project.name}
            </span>
          </span>
        )}
      </td>
      <td className={cn(CELL, 'text-muted-foreground')}>
        <Visibility task={task} project={project} workspaceName={workspaceName} />
      </td>
    </tr>
  );
}

/** The due date, changed in place with the task panel's own picker. */
function DueCell({
  task,
  canEdit,
  onSave,
  className,
}: {
  task: Task;
  canEdit: boolean;
  onSave: (payload: UpdateTaskPayload) => void;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const late = !isFinished(task) && isOverdue(task);

  return (
    <TaskDatePopover schedule={task} onSave={onSave} open={open} onOpenChange={setOpen}>
      <CellButton
        onOpen={() => setOpen(true)}
        disabled={!canEdit}
        ariaLabel={`Due date for "${task.title}": ${formatDueDay(task) || 'none'}${late ? ', overdue' : ''}`}
        className={cn(className, late && 'text-destructive')}
      >
        {task.dueDate ? (
          formatDueDay(task)
        ) : (
          <CalendarDays className="size-4 text-muted-foreground/70" aria-hidden="true" />
        )}
      </CellButton>
    </TaskDatePopover>
  );
}

function Faces({ people }: { people: UserRef[] }) {
  if (people.length === 0) return null;
  const extra = people.length - FACES;
  return (
    <span className="flex items-center gap-1 px-1">
      <span className="sr-only">{people.map((person) => person.name).join(', ')}</span>
      {people.slice(0, FACES).map((person) => (
        <span key={person.id} aria-hidden="true" className="flex">
          <PersonAvatar
            name={person.name}
            avatarUrl={person.avatarUrl}
            className="size-6"
            fallbackClassName="text-[10px]"
            title={person.name}
          />
        </span>
      ))}
      {extra > 0 && (
        <span
          aria-hidden="true"
          title={people
            .slice(FACES)
            .map((person) => person.name)
            .join(', ')}
          className="text-xs text-muted-foreground"
        >
          +{extra}
        </span>
      )}
    </span>
  );
}

/**
 * Who can open it, which is whoever can open its project. A task in no project
 * is open to the workspace; one whose project is not known here says nothing
 * rather than guess.
 */
function Visibility({
  task,
  project,
  workspaceName,
}: {
  task: Task;
  project: Project | undefined;
  workspaceName: string;
}) {
  if (task.projectId && !project) return null;
  const restricted = project?.visibility === ProjectVisibility.PRIVATE;
  const Icon = restricted ? Lock : Building2;
  const label = restricted ? 'Project members' : workspaceName;
  return (
    <span className="flex items-center gap-1.5 px-1">
      <Icon className="size-4 shrink-0" aria-hidden="true" />
      <span className="truncate" title={label}>
        {label}
      </span>
    </span>
  );
}
