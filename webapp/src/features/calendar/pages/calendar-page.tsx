import { BOARD_TASK_LIMIT, PAGINATION_MAX_LIMIT, WorkspaceRole } from '@coretask/contracts';
import { Link, useNavigate } from '@tanstack/react-router';
import { ChevronLeft, ChevronRight, CircleCheckBig, FolderKanban, Ticket } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';

import { PageHeader } from '@/components/common/page-header';
import { EmptyState } from '@/components/feedback/empty-state';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useProjects } from '@/features/projects/hooks/use-projects';
import { TaskDetailPanel } from '@/features/tasks/components/task-detail-dialog';
import { useTasks } from '@/features/tasks/hooks/use-tasks';
import { TicketDetailDialog } from '@/features/tickets/components/ticket-detail-dialog';
import { useTickets } from '@/features/tickets/hooks/use-tickets';
import { useActiveWorkspace } from '@/features/workspaces/hooks/use-workspaces';
import { asLocalDate, cn } from '@/lib/utils';

type ItemKind = 'task' | 'ticket' | 'project';
type CalendarItem = {
  id: string;
  kind: ItemKind;
  title: string;
  date: string;
  detail: string;
  /** What the link names: the task or project id, or the ticket's key. */
  target: string;
};

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
/** Entries a day cell shows before it folds the rest into "+N more". */
const CELL_ITEMS = 3;

interface CalendarPageProps {
  /** The task open over the month, from `?task=`. */
  taskId?: string | null;
  /** The ticket open over the month, from `?ticket=`. */
  ticketKey?: string | null;
}

export function CalendarPage({ taskId = null, ticketKey = null }: CalendarPageProps = {}) {
  const { workspace, isLoading: workspaceLoading } = useActiveWorkspace();
  const navigate = useNavigate();
  const [month, setMonth] = useState(() => startOfMonth(new Date()));
  const [filter, setFilter] = useState<'all' | ItemKind>('all');
  const range = useMemo(() => calendarRange(month), [month]);
  const [selectedDate, setSelectedDate] = useState(() => dayKey(new Date()));
  const dayListRef = useRef<HTMLDivElement>(null);
  const role = (workspace?.role ?? WorkspaceRole.GUEST) as WorkspaceRole;

  const tasks = useTasks(workspace?.id, {
    dueAfter: range.start.toISOString(),
    dueBefore: range.end.toISOString(),
    limit: BOARD_TASK_LIMIT,
  });
  const tickets = useTickets(workspace?.id, {
    dueAfter: range.start.toISOString(),
    dueBefore: range.end.toISOString(),
    includeClosed: true,
    limit: PAGINATION_MAX_LIMIT,
  });
  const projects = useProjects(workspace?.id, { limit: PAGINATION_MAX_LIMIT });

  const items = useMemo<CalendarItem[]>(() => {
    const taskItems: CalendarItem[] = (tasks.data?.items ?? []).flatMap((task) =>
      task.dueDate
        ? [
            {
              id: task.id,
              kind: 'task',
              title: task.title,
              // The calendar date as stored, not its UTC midnight read in
              // local time — which put every due date a day early in Texas.
              date: dayKey(asLocalDate(task.dueDate)),
              detail: task.status.replaceAll('_', ' '),
              target: task.id,
            },
          ]
        : [],
    );
    const ticketItems: CalendarItem[] = (tickets.data?.items ?? []).flatMap((ticketItem) =>
      ticketItem.dueDate
        ? [
            {
              id: ticketItem.id,
              kind: 'ticket',
              title: ticketItem.title,
              date: dayKey(asLocalDate(ticketItem.dueDate)),
              detail: `${ticketItem.key} · ${ticketItem.status.replaceAll('_', ' ')}`,
              target: ticketItem.key,
            },
          ]
        : [],
    );
    const projectItems: CalendarItem[] = (projects.data?.items ?? []).flatMap((project) => {
      if (!project.dueDate) return [];
      const due = asLocalDate(project.dueDate);
      if (due < range.start || due > range.end) return [];
      return [
        {
          id: project.id,
          kind: 'project',
          title: project.name,
          date: dayKey(due),
          detail: `${project.key} milestone`,
          target: project.id,
        },
      ];
    });
    return [...taskItems, ...ticketItems, ...projectItems];
  }, [projects.data, range, tasks.data, tickets.data]);

  const visibleItems = filter === 'all' ? items : items.filter((item) => item.kind === filter);
  const days = useMemo(() => eachDay(range.start, range.end), [range]);
  const selectedItems = visibleItems.filter((item) => item.date === selectedDate);
  const isLoading = workspaceLoading || tasks.isLoading || tickets.isLoading || projects.isLoading;

  /** Another task in the same panel: a subtask, or its parent. */
  const openTask = (id: string) =>
    void navigate({ to: '/calendar', search: { task: id }, replace: true, resetScroll: false });
  /** Back to the bare month, without a history entry for the panel closing. */
  const closeEntry = () =>
    void navigate({ to: '/calendar', search: {}, replace: true, resetScroll: false });

  /** "+N more" picks the day and brings its full list, below the month, into view. */
  const showDay = (key: string) => {
    setSelectedDate(key);
    dayListRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  };

  if (isLoading) return <CalendarSkeleton />;
  if (!workspace)
    return (
      <EmptyState
        icon={FolderKanban}
        title="No workspace yet"
        description="Create a workspace to see its schedule."
        className="mt-10"
      />
    );

  return (
    <div className="mx-auto w-full max-w-[1440px] space-y-6">
      <PageHeader
        title="Calendar"
        description={`Deadlines and milestones across ${workspace.name}.`}
        actions={
          <Button
            variant="outline"
            onClick={() => {
              const today = startOfMonth(new Date());
              setMonth(today);
              setSelectedDate(dayKey(new Date()));
            }}
          >
            Today
          </Button>
        }
      />

      <Card className="overflow-hidden">
        <CardHeader className="flex-row items-center justify-between border-b pb-5">
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Previous month"
              onClick={() => setMonth(addMonths(month, -1))}
            >
              <ChevronLeft />
            </Button>
            <CardTitle className="min-w-36 text-center text-base">
              {month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}
            </CardTitle>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Next month"
              onClick={() => setMonth(addMonths(month, 1))}
            >
              <ChevronRight />
            </Button>
          </div>
          <div className="flex flex-wrap gap-1 rounded-lg bg-muted p-1">
            {(['all', 'task', 'ticket', 'project'] as const).map((value) => (
              <Button
                key={value}
                size="sm"
                variant={filter === value ? 'secondary' : 'ghost'}
                className="h-7 capitalize"
                onClick={() => setFilter(value)}
              >
                {value === 'all' ? 'All' : `${value}s`}
              </Button>
            ))}
          </div>
        </CardHeader>
        <CardContent className="p-0">
          <div className="grid grid-cols-7 border-b bg-muted/35">
            {WEEKDAYS.map((day) => (
              <div
                key={day}
                className="px-2 py-2 text-center text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
              >
                {day}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7">
            {days.map((date) => {
              const key = dayKey(date);
              const dayItems = visibleItems.filter((item) => item.date === key);
              const currentMonth = date.getMonth() === month.getMonth();
              const selected = selectedDate === key;
              const hidden = dayItems.length - CELL_ITEMS;
              return (
                <div
                  key={key}
                  className={cn(
                    'relative min-h-24 border-b border-r p-2 transition-colors hover:bg-muted/45 sm:min-h-32',
                    !currentMonth && 'bg-muted/20 text-muted-foreground',
                    selected && 'bg-primary/[0.07] ring-1 ring-inset ring-primary/40',
                  )}
                >
                  {/*
                   * The whole cell picks the day, as before. It is a layer under
                   * the entries rather than their parent, because a link inside a
                   * button is not a link: the entries above it open themselves.
                   */}
                  <button
                    type="button"
                    aria-label={dayLabel(key, dayItems.length)}
                    aria-pressed={selected}
                    onClick={() => setSelectedDate(key)}
                    className="absolute inset-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  />
                  <span
                    aria-hidden="true"
                    className={cn(
                      'pointer-events-none relative inline-flex size-7 items-center justify-center rounded-full text-xs font-semibold',
                      key === dayKey(new Date()) && 'bg-primary text-primary-foreground',
                    )}
                  >
                    {date.getDate()}
                  </span>
                  <div className="pointer-events-none relative mt-1 space-y-1">
                    {dayItems.slice(0, CELL_ITEMS).map((item) => (
                      <EntryLink
                        key={`${item.kind}-${item.id}`}
                        item={item}
                        title={item.title}
                        onClick={() => setSelectedDate(key)}
                        className={cn(
                          'pointer-events-auto block truncate rounded-md border-l-2 px-1.5 py-1 text-[10px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:text-xs',
                          itemTone(item.kind),
                        )}
                      >
                        {item.title}
                      </EntryLink>
                    ))}
                    {hidden > 0 && (
                      <button
                        type="button"
                        aria-label={`+${hidden} more on ${formatSelectedDate(key)}`}
                        onClick={() => showDay(key)}
                        className="pointer-events-auto block cursor-pointer rounded px-1 text-[10px] text-muted-foreground hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        +{hidden} more
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </CardContent>
      </Card>

      <Card ref={dayListRef} className="scroll-mt-6">
        <CardHeader>
          <CardTitle>{formatSelectedDate(selectedDate)}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-2 pt-0 md:grid-cols-2 xl:grid-cols-3">
          {selectedItems.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing scheduled for this day.</p>
          ) : (
            selectedItems.map((item) => (
              <Button
                key={`${item.kind}-${item.id}`}
                asChild
                variant="outline"
                className="h-auto justify-start whitespace-normal px-3 py-3 text-left"
              >
                <EntryLink item={item}>
                  {item.kind === 'task' ? (
                    <CircleCheckBig className="text-primary-strong" />
                  ) : item.kind === 'ticket' ? (
                    <Ticket className="text-warning-strong" />
                  ) : (
                    <FolderKanban className="text-chart-5" />
                  )}
                  <span className="min-w-0">
                    <span className="block truncate">{item.title}</span>
                    <span className="block text-xs font-normal capitalize text-muted-foreground">
                      {item.detail}
                    </span>
                  </span>
                </EntryLink>
              </Button>
            ))
          )}
        </CardContent>
      </Card>

      <TaskDetailPanel
        workspaceId={workspace.id}
        taskId={taskId}
        onOpenTask={openTask}
        onClose={closeEntry}
        role={role}
      />
      <TicketDetailDialog
        workspaceId={workspace.id}
        idOrKey={taskId ? null : ticketKey}
        onClose={closeEntry}
        role={role}
      />
    </div>
  );
}

/**
 * Where a calendar entry goes. A task or ticket opens over the month, so the
 * reader keeps their place in it; a project milestone is the project itself.
 */
function EntryLink({
  item,
  ...props
}: { item: CalendarItem } & Omit<React.ComponentProps<'a'>, 'href'>) {
  if (item.kind === 'project')
    return <Link to="/projects/$projectId/board" params={{ projectId: item.target }} {...props} />;
  return (
    <Link
      to="/calendar"
      search={item.kind === 'task' ? { task: item.target } : { ticket: item.target }}
      resetScroll={false}
      {...props}
    />
  );
}

function startOfMonth(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}
function addMonths(date: Date, amount: number) {
  return new Date(date.getFullYear(), date.getMonth() + amount, 1);
}
function dayKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
function calendarRange(month: Date) {
  const start = startOfMonth(month);
  const mondayOffset = (start.getDay() + 6) % 7;
  start.setDate(start.getDate() - mondayOffset);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 41);
  end.setHours(23, 59, 59, 999);
  return { start, end };
}
function eachDay(start: Date, end: Date) {
  const days: Date[] = [];
  for (const cursor = new Date(start); cursor <= end; cursor.setDate(cursor.getDate() + 1))
    days.push(new Date(cursor));
  return days;
}
function itemTone(kind: ItemKind) {
  return kind === 'task'
    ? 'border-primary bg-primary/10 hover:bg-primary/20'
    : kind === 'ticket'
      ? 'border-warning bg-warning/10 hover:bg-warning/20'
      : 'border-chart-5 bg-chart-5/10 hover:bg-chart-5/20';
}
function formatSelectedDate(key: string) {
  const [year, month, day] = key.split('-').map(Number);
  return new Date(year!, month! - 1, day).toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });
}
/** The day button's name: the date, and how much is on it. */
function dayLabel(key: string, count: number) {
  const date = formatSelectedDate(key);
  if (count === 0) return date;
  return `${date}, ${count} ${count === 1 ? 'item' : 'items'}`;
}
function CalendarSkeleton() {
  return (
    <div className="space-y-6">
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-[650px] w-full rounded-xl" />
    </div>
  );
}
