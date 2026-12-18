import {
  DEFAULT_MY_TASKS_RULES,
  MY_TASKS_BUCKETS,
  MY_TASKS_BUCKET_LABEL,
  MyTasksBucket,
  TaskStatus,
  myTasksBucketFor,
} from '@coretask/contracts';
import type { Task } from '@coretask/types';
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  TouchSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import { ChevronDown, ChevronRight, CircleCheck, ListTree, MoreHorizontal } from 'lucide-react';
import { useMemo, useState } from 'react';

import { PersonAvatar } from '@/components/data-display/person-avatar';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useProjects } from '@/features/projects/hooks/use-projects';
import { TagChips } from '@/features/tags/components/tag-chip';
import { cn, formatDue, isOverdue, ymd } from '@/lib/utils';

import {
  useMyTaskPlacements,
  useMyTasksRules,
  usePlaceMyTask,
} from '../hooks/use-my-task-placements';
import { useTaskFamilies, useTaskSubtasks, useUpdateTask } from '../hooks/use-tasks';
import { familiesOf, parentsToRead, type FamilyRow } from '../lib/my-task-families';
import { useTaskRowMenu } from '../lib/task-row-menu-context';

/** Main tasks a section draws before "Show more": one person here has 345. */
const SECTION_PAGE = 50;

/**
 * My Tasks in Asana's four sections. Where a task sits is the reader's own
 * choice — drag it, or use its menu — and is stored per person, so it never
 * moves the task in anyone else's list or in its project.
 *
 * In the list each main task is followed by its subtasks, whoever has them: a
 * main task's steps are often assigned to nobody, and a subtask of the
 * reader's means little without the task it belongs to. A parent that is not
 * the reader's own is drawn to hold theirs, and cannot be moved.
 */
export function MyTasksSections({
  workspaceId,
  tasks,
  canEdit,
  onOpen,
  layout = 'list',
}: {
  workspaceId: string | undefined;
  tasks: Task[];
  canEdit: boolean;
  onOpen: (taskId: string) => void;
  /** Stacked sections (Asana's List), or the same sections as Board columns. */
  layout?: 'list' | 'board';
}) {
  const { data: placements } = useMyTaskPlacements(workspaceId);
  const { data: rules } = useMyTasksRules(workspaceId);
  const place = usePlaceMyTask(workspaceId);
  const { data: projects } = useProjects(workspaceId, { limit: 100 });
  const [collapsed, setCollapsed] = useState<Set<MyTasksBucket>>(new Set());
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [shown, setShown] = useState<Partial<Record<MyTasksBucket, number>>>({});
  const [dragging, setDragging] = useState<Task | null>(null);

  const projectById = useMemo(
    () => new Map((projects?.items ?? []).map((project) => [project.id, project])),
    [projects],
  );

  // Where each task shows: its owner's placement, unless an auto-sort rule
  // moves it — and a move its owner made today always stands.
  const bucketOf = useMemo(() => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const today = ymd(now);
    const where = new Map((placements ?? []).map((entry) => [entry.taskId, entry]));
    return (task: Task): MyTasksBucket => {
      const placement = where.get(task.id);
      return myTasksBucketFor({
        placed: placement?.bucket ?? null,
        placedToday: Boolean(placement?.placedAt && Date.parse(placement.placedAt) >= startOfToday),
        dueDate: task.dueDate,
        completed: task.status === TaskStatus.DONE,
        rules: rules ?? DEFAULT_MY_TASKS_RULES,
        today,
      });
    };
  }, [placements, rules]);

  const buckets = useMemo(() => {
    const grouped = new Map<MyTasksBucket, Task[]>(MY_TASKS_BUCKETS.map((bucket) => [bucket, []]));
    for (const task of tasks) grouped.get(bucketOf(task))?.push(task);
    // Soonest due first within a section, undated last — Asana's default sort.
    for (const list of grouped.values()) {
      list.sort((a, b) => {
        if (a.dueDate === b.dueDate) return a.title.localeCompare(b.title);
        if (!a.dueDate) return 1;
        if (!b.dueDate) return -1;
        return a.dueDate.localeCompare(b.dueDate);
      });
    }
    return grouped;
  }, [tasks, bucketOf]);

  // Parents first without their subtasks, to know which to ask for.
  const parentIds = useMemo(() => {
    if (layout === 'board') return [];
    const ids = MY_TASKS_BUCKETS.filter((bucket) => !collapsed.has(bucket)).flatMap((bucket) =>
      parentsToRead(
        familiesOf(buckets.get(bucket) ?? [], tasks, undefined).slice(
          0,
          shown[bucket] ?? SECTION_PAGE,
        ),
      ),
    );
    return [...new Set(ids)].sort();
  }, [buckets, tasks, layout, collapsed, shown]);
  const { data: families } = useTaskFamilies(workspaceId, parentIds);

  const toggleFamily = (key: string) =>
    setClosed((previous) => {
      const next = new Set(previous);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
  );

  const onDragEnd = (event: DragEndEvent) => {
    setDragging(null);
    const bucket = event.over?.data.current?.['bucket'] as MyTasksBucket | undefined;
    const taskId = String(event.active.id);
    if (!bucket) return;
    const task = tasks.find((entry) => entry.id === taskId);
    if (task && bucket !== bucketOf(task)) place.mutate({ taskId, bucket });
  };

  const toggle = (bucket: MyTasksBucket) =>
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(bucket)) next.delete(bucket);
      else next.add(bucket);
      return next;
    });

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={pointerWithin}
      onDragStart={(event) =>
        setDragging(tasks.find((task) => task.id === String(event.active.id)) ?? null)
      }
      onDragEnd={onDragEnd}
      onDragCancel={() => setDragging(null)}
    >
      {layout === 'board' ? (
        <div className="flex gap-3 overflow-x-auto pb-2" aria-label="My tasks board">
          {MY_TASKS_BUCKETS.map((bucket) => (
            <BucketColumn
              key={bucket}
              bucket={bucket}
              tasks={buckets.get(bucket) ?? []}
              canEdit={canEdit}
              workspaceId={workspaceId}
              projectById={projectById}
              onOpen={onOpen}
              onMove={(taskId, next) => place.mutate({ taskId, bucket: next })}
            />
          ))}
        </div>
      ) : (
        <div className="space-y-4">
          {MY_TASKS_BUCKETS.map((bucket) => (
            <BucketSection
              key={bucket}
              bucket={bucket}
              count={buckets.get(bucket)?.length ?? 0}
              rows={familiesOf(buckets.get(bucket) ?? [], tasks, families)}
              limit={shown[bucket] ?? SECTION_PAGE}
              onShowMore={() =>
                setShown((now) => ({
                  ...now,
                  [bucket]: (now[bucket] ?? SECTION_PAGE) + SECTION_PAGE,
                }))
              }
              closed={closed}
              onToggleFamily={toggleFamily}
              collapsed={collapsed.has(bucket)}
              canEdit={canEdit}
              workspaceId={workspaceId}
              projectById={projectById}
              onToggle={() => toggle(bucket)}
              onOpen={onOpen}
              onMove={(taskId, next) => place.mutate({ taskId, bucket: next })}
            />
          ))}
        </div>
      )}

      <DragOverlay dropAnimation={null}>
        {dragging && (
          <div className="max-w-80 truncate rounded-md border border-border bg-popover px-3 py-2 text-sm font-medium shadow-lg">
            {dragging.title}
          </div>
        )}
      </DragOverlay>
    </DndContext>
  );
}

/** One section as a Board column: drop a card on it to move the task there. */
function BucketColumn({
  bucket,
  tasks,
  canEdit,
  workspaceId,
  projectById,
  onOpen,
  onMove,
}: {
  bucket: MyTasksBucket;
  tasks: Task[];
  canEdit: boolean;
  workspaceId: string | undefined;
  projectById: Map<string, { id: string; name: string; color: string }>;
  onOpen: (taskId: string) => void;
  onMove: (taskId: string, bucket: MyTasksBucket) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `bucket:${bucket}`, data: { bucket } });

  return (
    <section
      ref={setNodeRef}
      aria-label={MY_TASKS_BUCKET_LABEL[bucket]}
      className={cn(
        'flex w-72 shrink-0 flex-col gap-2 rounded-lg bg-muted/40 p-2 transition-colors',
        isOver && 'bg-primary/5 ring-1 ring-primary/30',
      )}
    >
      <h2 className="flex items-center gap-1.5 px-1 text-sm font-semibold">
        {MY_TASKS_BUCKET_LABEL[bucket]}
        <span className="rounded-full bg-background px-1.5 text-xs font-normal text-muted-foreground">
          {tasks.length}
        </span>
      </h2>
      <ul className="flex min-h-16 flex-col gap-2">
        {tasks.length === 0 ? (
          <li className="rounded-md border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
            {bucket === MyTasksBucket.RECENTLY_ASSIGNED ? 'Nothing new.' : 'Drag tasks here.'}
          </li>
        ) : (
          tasks.map((task) => (
            <li key={task.id}>
              <TaskLine
                task={task}
                bucket={bucket}
                canEdit={canEdit}
                workspaceId={workspaceId}
                project={task.projectId ? projectById.get(task.projectId) : undefined}
                onOpen={onOpen}
                onMove={onMove}
                variant="card"
              />
            </li>
          ))
        )}
      </ul>
    </section>
  );
}

function BucketSection({
  bucket,
  count,
  rows,
  limit,
  onShowMore,
  closed,
  onToggleFamily,
  collapsed,
  canEdit,
  workspaceId,
  projectById,
  onToggle,
  onOpen,
  onMove,
}: {
  bucket: MyTasksBucket;
  /** The reader's own tasks here; the rows hold other people's subtasks too. */
  count: number;
  rows: FamilyRow[];
  /** Main tasks to draw. */
  limit: number;
  onShowMore: () => void;
  /** Main tasks folded shut, by `section:task`. */
  closed: ReadonlySet<string>;
  onToggleFamily: (key: string) => void;
  collapsed: boolean;
  canEdit: boolean;
  workspaceId: string | undefined;
  projectById: Map<string, { id: string; name: string; color: string }>;
  onToggle: () => void;
  onOpen: (taskId: string) => void;
  onMove: (taskId: string, bucket: MyTasksBucket) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `bucket:${bucket}`, data: { bucket } });

  return (
    <section
      ref={setNodeRef}
      aria-label={MY_TASKS_BUCKET_LABEL[bucket]}
      className={cn(
        'rounded-lg transition-colors',
        isOver && 'bg-primary/5 ring-1 ring-primary/30',
      )}
    >
      <h2 className="flex items-center gap-1.5 px-1 py-1.5">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={!collapsed}
          className="flex cursor-pointer items-center gap-1.5 rounded text-sm font-semibold focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
        >
          {collapsed ? (
            <ChevronRight className="size-4 text-muted-foreground" aria-hidden="true" />
          ) : (
            <ChevronDown className="size-4 text-muted-foreground" aria-hidden="true" />
          )}
          {MY_TASKS_BUCKET_LABEL[bucket]}
        </button>
        <span className="rounded-full bg-muted px-1.5 text-xs text-muted-foreground">{count}</span>
      </h2>

      {!collapsed && (
        <ul className="divide-y divide-border/70 border-y border-border/70">
          {rows.length === 0 ? (
            <li className="px-3 py-3 text-sm text-muted-foreground">
              {bucket === MyTasksBucket.RECENTLY_ASSIGNED
                ? 'Nothing new. Tasks assigned to you land here first.'
                : 'Drag tasks here.'}
            </li>
          ) : (
            rows
              .slice(0, limit)
              .map((row) => (
                <FamilyItem
                  key={row.task.id}
                  row={row}
                  depth={0}
                  bucket={bucket}
                  canEdit={canEdit}
                  workspaceId={workspaceId}
                  projectById={projectById}
                  closed={closed}
                  onToggleFamily={onToggleFamily}
                  onOpen={onOpen}
                  onMove={onMove}
                />
              ))
          )}
          {rows.length > limit && (
            <li className="px-2 py-1.5">
              <Button variant="ghost" size="sm" onClick={onShowMore}>
                Show more ({(rows.length - limit).toLocaleString()} left)
              </Button>
            </li>
          )}
        </ul>
      )}
    </section>
  );
}

/** A task and, under it, its subtasks: the open ones, then the finished on request. */
function FamilyItem({
  row,
  depth,
  bucket,
  canEdit,
  workspaceId,
  projectById,
  closed,
  onToggleFamily,
  onOpen,
  onMove,
}: {
  row: FamilyRow;
  depth: number;
  bucket: MyTasksBucket;
  canEdit: boolean;
  workspaceId: string | undefined;
  projectById: Map<string, { id: string; name: string; color: string }>;
  closed: ReadonlySet<string>;
  onToggleFamily: (key: string) => void;
  onOpen: (taskId: string) => void;
  onMove: (taskId: string, bucket: MyTasksBucket) => void;
}) {
  const { task } = row;
  const key = `${bucket}:${task.id}`;
  // Somebody else's subtask opens in the panel for its own; its count says it has some.
  const expandable =
    row.children.length > 0 || (task.subtaskCount > 0 && (row.mine || depth === 0));
  const open = expandable && !closed.has(key);
  const [showFinished, setShowFinished] = useState(false);
  const { data: all } = useTaskSubtasks(workspaceId, task.id, open && showFinished);
  const finished = (all ?? []).filter(isFinished);

  const shared = { bucket, canEdit, workspaceId, onOpen, onMove };
  const indent = { paddingLeft: `${(depth + 1) * INDENT_REM + 1.75}rem` };

  return (
    <li>
      <TaskLine
        {...shared}
        task={task}
        mine={row.mine}
        depth={depth}
        project={depth === 0 && task.projectId ? projectById.get(task.projectId) : undefined}
        expanded={expandable ? open : undefined}
        onToggle={() => onToggleFamily(key)}
      />
      {open && (
        <ul
          aria-label={`Subtasks of ${task.title}`}
          className="divide-y divide-border/70 border-t border-border/70 empty:hidden"
        >
          {row.children.map((child) => (
            <FamilyItem
              {...shared}
              key={child.task.id}
              row={child}
              depth={depth + 1}
              projectById={projectById}
              closed={closed}
              onToggleFamily={onToggleFamily}
            />
          ))}
          {row.finished > 0 && (
            <li className="py-1" style={indent}>
              <button
                type="button"
                aria-expanded={showFinished}
                onClick={() => setShowFinished((now) => !now)}
                className="cursor-pointer rounded text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
              >
                {showFinished ? 'Hide' : 'Show'} {row.finished} completed
              </button>
            </li>
          )}
          {showFinished &&
            finished.map((subtask) => (
              <li key={subtask.id}>
                <TaskLine
                  {...shared}
                  task={subtask}
                  mine={false}
                  depth={depth + 1}
                  project={undefined}
                />
              </li>
            ))}
        </ul>
      )}
    </li>
  );
}

const INDENT_REM = 1.75;
const isFinished = (task: Task) =>
  task.status === TaskStatus.DONE || task.status === TaskStatus.CANCELLED;

function TaskLine({
  task,
  bucket,
  canEdit,
  workspaceId,
  project,
  onOpen,
  onMove,
  variant = 'line',
  mine = true,
  depth = 0,
  expanded,
  onToggle,
}: {
  task: Task;
  bucket: MyTasksBucket;
  canEdit: boolean;
  workspaceId: string | undefined;
  project: { name: string; color: string } | undefined;
  onOpen: (taskId: string) => void;
  onMove: (taskId: string, bucket: MyTasksBucket) => void;
  /** A row in a section, or a card in a Board column. */
  variant?: 'line' | 'card';
  /** Whether it is the reader's own: only those have a place in My Tasks to change. */
  mine?: boolean;
  /** How far under its main task it sits. */
  depth?: number;
  /** Whether its subtasks show under it; absent when it has none to show. */
  expanded?: boolean | undefined;
  onToggle?: () => void;
}) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    // The same parent may stand in two sections, over the subtasks in each.
    id: mine ? task.id : `${bucket}:${task.id}`,
    disabled: !mine,
  });
  const updateTask = useUpdateTask(workspaceId);
  const openMenu = useTaskRowMenu();
  const done = task.status === TaskStatus.DONE;
  const overdue = !done && isOverdue(task);

  return (
    <div
      ref={setNodeRef}
      onContextMenu={openMenu ? (event) => openMenu(event, task) : undefined}
      style={
        variant === 'line' && depth > 0
          ? { paddingLeft: `${depth * INDENT_REM + 0.5}rem` }
          : undefined
      }
      className={cn(
        'group flex items-center gap-2 bg-background px-2 py-1.5 hover:bg-muted/40',
        variant === 'card' &&
          'flex-wrap rounded-md border border-border px-2.5 py-2 shadow-xs hover:bg-background hover:shadow-sm',
        isDragging && 'opacity-40',
      )}
    >
      {variant === 'line' &&
        (expanded === undefined ? (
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
        ))}

      <button
        type="button"
        disabled={!canEdit || updateTask.isPending}
        aria-pressed={done}
        aria-label={`Mark "${task.title}" ${done ? 'incomplete' : 'complete'}`}
        onClick={() =>
          updateTask.mutate({
            taskId: task.id,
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

      <button
        type="button"
        {...(mine ? { ...listeners, ...attributes } : {})}
        onClick={() => onOpen(task.id)}
        className={cn(
          'min-w-0 flex-1 cursor-pointer py-0.5 text-left text-sm focus-visible:outline-none focus-visible:underline',
          variant === 'card' ? 'line-clamp-2 font-medium' : 'flex items-baseline gap-2',
        )}
      >
        {variant === 'card' ? (
          task.title
        ) : (
          <>
            <span
              className={cn(
                'truncate',
                depth === 0 && expanded !== undefined && 'font-medium',
                done && 'text-muted-foreground line-through',
              )}
            >
              {task.title}
            </span>
            {task.subtaskCount > 0 && (
              <span className="inline-flex shrink-0 items-center gap-1 self-center text-xs tabular-nums text-muted-foreground">
                <ListTree className="size-3.5" aria-hidden="true" />
                <span aria-hidden="true">
                  {task.completedSubtaskCount}/{task.subtaskCount}
                </span>
                <span className="sr-only">
                  , {task.completedSubtaskCount} of {task.subtaskCount} subtasks done
                </span>
              </span>
            )}
            {/* Under its parent already, a nested row has no need to name it. */}
            {task.parent && depth === 0 && (
              <ParentNote title={task.parent.title} className="max-w-[45%] shrink-0" />
            )}
          </>
        )}
      </button>
      {variant === 'card' && task.parent && (
        <ParentNote title={task.parent.title} className="basis-full pl-7" />
      )}
      {variant === 'card' && task.tags?.length > 0 && (
        <TagChips tags={task.tags} max={2} className="basis-full pl-7" />
      )}

      {project && (
        <span
          className={cn(
            'hidden max-w-[30%] shrink-0 items-center gap-1.5 truncate rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground sm:flex',
            variant === 'card' && 'ml-7 max-w-[60%]',
          )}
        >
          <span
            className="size-2 shrink-0 rounded-[3px]"
            style={{ backgroundColor: project.color }}
            aria-hidden="true"
          />
          <span className="truncate">{project.name}</span>
        </span>
      )}

      {task.dueDate && (
        <span
          className={cn(
            'w-24 shrink-0 text-right text-xs tabular-nums',
            overdue ? 'font-medium text-destructive' : 'text-muted-foreground',
          )}
        >
          {formatDue(task, { done })}
        </span>
      )}

      {!mine && task.assignee && (
        <PersonAvatar
          name={task.assignee.name}
          avatarUrl={task.assignee.avatarUrl}
          className="size-6"
        />
      )}

      {mine ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              className="size-7 opacity-0 focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100"
              aria-label={`Move "${task.title}" to another section`}
            >
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            <DropdownMenuLabel>Move to</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={bucket}
              onValueChange={(value) => onMove(task.id, value as MyTasksBucket)}
            >
              {MY_TASKS_BUCKETS.map((option) => (
                <DropdownMenuRadioItem key={option} value={option}>
                  {MY_TASKS_BUCKET_LABEL[option]}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <span className="size-7 shrink-0" aria-hidden="true" />
      )}
    </div>
  );
}

/**
 * Asana's "‹ Parent" beside a subtask: which of fifty properties a step like
 * "Edit the custom field" is for. Read aloud as ", subtask of …".
 */
function ParentNote({ title, className }: { title: string; className?: string }) {
  return (
    <span className={cn('truncate text-xs font-normal text-muted-foreground', className)}>
      <span aria-hidden="true">‹</span>
      <span className="sr-only">, subtask of</span> {title}
    </span>
  );
}
