import type { MyTaskFamilies, Task } from '@coretask/types';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { setupUser } from '@/test/test-utils';

import { MyTasksSections } from './my-tasks-sections';

const place = vi.fn();

let askedFor: string[] = [];
let families: MyTaskFamilies | undefined;
let finished: Task[] = [];
let rules = { dueToday: false, dueThisWeek: false };

vi.mock('../hooks/use-my-task-placements', () => ({
  useMyTaskPlacements: () => ({ data: [{ taskId: 't-2', bucket: 'TODAY' }] }),
  usePlaceMyTask: () => ({ mutate: place, isPending: false }),
  useMyTasksRules: () => ({ data: rules }),
}));
vi.mock('../hooks/use-tasks', () => ({
  useUpdateTask: () => ({ mutate: vi.fn(), isPending: false }),
  useTaskFamilies: (_workspaceId: string, ids: string[]) => {
    askedFor = ids;
    return { data: families };
  },
  useTaskSubtasks: (_workspaceId: string, _taskId: string, enabled: boolean) => ({
    data: enabled ? finished : undefined,
  }),
}));
vi.mock('@/features/projects/hooks/use-projects', () => ({
  useProjects: () => ({ data: { items: [{ id: 'p-1', name: 'Maintenance', color: '#f00' }] } }),
}));

const task = (id: string, title: string, over: Partial<Task> = {}): Task =>
  ({
    id,
    title,
    status: 'TODO',
    projectId: 'p-1',
    dueDate: null,
    completedAt: null,
    parentTaskId: null,
    subtaskCount: 0,
    completedSubtaskCount: 0,
    assignee: null,
    tags: [],
    ...over,
  }) as Task;

const today = new Date();
const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}T00:00:00.000Z`;

const renderSections = (layout: 'list' | 'board', extra: Task[] = []) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MyTasksSections
        workspaceId="ws-1"
        tasks={[
          task('t-1', 'Leak under the sink', {
            tags: [{ id: 'g-1', name: 'Urgent', color: 'red' }],
          }),
          task('t-2', 'Replace the bulb'),
          ...extra,
        ]}
        canEdit
        onOpen={vi.fn()}
        layout={layout}
      />
    </QueryClientProvider>,
  );

beforeEach(() => {
  place.mockReset();
  askedFor = [];
  families = undefined;
  finished = [];
  rules = { dueToday: false, dueThisWeek: false };
});

describe('MyTasksSections', () => {
  it('draws the same sections as Board columns, with cards in them', async () => {
    const user = setupUser();
    renderSections('board');

    const board = screen.getByLabelText('My tasks board');
    const columns = within(board).getAllByRole('region');
    expect(columns.map((column) => column.getAttribute('aria-label'))).toEqual([
      'Recently assigned',
      'Do today',
      'Do next week',
      'Do later',
    ]);
    expect(within(columns[0] as HTMLElement).getByText('Leak under the sink')).toBeInTheDocument();
    expect(within(columns[0] as HTMLElement).getByText('Urgent')).toBeInTheDocument();
    expect(within(columns[1] as HTMLElement).getByText('Replace the bulb')).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: 'Move "Leak under the sink" to another section' }),
    );
    await user.click(screen.getByRole('menuitemradio', { name: 'Do later' }));
    expect(place).toHaveBeenCalledWith({ taskId: 't-1', bucket: 'LATER' });
  });

  it('stacks them as sections in the list layout', () => {
    renderSections('list');
    expect(screen.queryByLabelText('My tasks board')).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Do today' })).toHaveTextContent('Replace the bulb');
  });

  it('nests a subtask under its main task, though that is somebody else’s', () => {
    const step = task('t-4', 'Edit the custom field', {
      parentTaskId: 't-9',
      parent: { id: 't-9', title: '17007 Maravillas Cove Drive' },
    });

    const { unmount } = renderSections('list', [step]);
    const steps = screen.getByRole('list', { name: 'Subtasks of 17007 Maravillas Cove Drive' });
    expect(within(steps).getByText('Edit the custom field')).toBeInTheDocument();
    expect(askedFor).toEqual(['t-9']);
    // Only the reader's own work has a place in My Tasks to change.
    expect(
      screen.queryByRole('button', {
        name: 'Move "17007 Maravillas Cove Drive" to another section',
      }),
    ).not.toBeInTheDocument();
    unmount();

    renderSections('board', [step]);
    expect(screen.getByRole('region', { name: 'Recently assigned' })).toHaveTextContent(
      '‹, subtask of 17007 Maravillas Cove Drive',
    );
  });

  it('shows every open subtask of a main task, and its finished ones when asked', async () => {
    const user = setupUser();
    const main = task('t-5', 'Review the CoreTask system', {
      subtaskCount: 3,
      completedSubtaskCount: 1,
    });
    const step = (id: string, title: string, over: Partial<Task> = {}) =>
      task(id, title, { parentTaskId: 't-5', parent: { id: 't-5', title: main.title }, ...over });
    families = { parents: [main], subtasks: [step('s-1', 'Check'), step('s-2', 'Report')] };
    finished = [step('s-1', 'Check'), step('s-3', 'Plan', { status: 'DONE' })];
    renderSections('list', [main]);

    const steps = screen.getByRole('list', { name: 'Subtasks of Review the CoreTask system' });
    expect(within(steps).getByText('Check')).toBeInTheDocument();
    expect(within(steps).getByText('Report')).toBeInTheDocument();
    expect(within(steps).queryByText('Plan')).not.toBeInTheDocument();

    await user.click(within(steps).getByRole('button', { name: 'Show 1 completed' }));
    expect(within(steps).getByText('Plan')).toBeInTheDocument();
    expect(within(steps).getAllByText('Check')).toHaveLength(1);

    await user.click(
      screen.getByRole('button', { name: 'Subtasks of "Review the CoreTask system"' }),
    );
    expect(screen.queryByText('Report')).not.toBeInTheDocument();
  });

  it('shows a subtask of the reader’s once, in the section it is in', () => {
    const main = task('t-6', 'Crystal Creek Air website', { subtaskCount: 1 });
    // Placed in Do today, while its main task is in Recently assigned.
    const step = task('t-2', 'Replace the bulb', { parentTaskId: 't-6' });
    families = { parents: [main], subtasks: [step] };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MyTasksSections workspaceId="ws-1" tasks={[main, step]} canEdit onOpen={vi.fn()} />
      </QueryClientProvider>,
    );

    expect(screen.getAllByText('Replace the bulb')).toHaveLength(1);
    const today = screen.getByRole('region', { name: 'Do today' });
    expect(within(today).getByText('Crystal Creek Air website')).toBeInTheDocument();
    expect(within(today).getByText('Replace the bulb')).toBeInTheDocument();
  });

  it('leaves a task due today where it is while the Do today rule is off', () => {
    const due = task('t-3', 'Pay the water bill', { dueDate: todayIso });

    renderSections('list', [due]);
    expect(screen.getByRole('region', { name: 'Recently assigned' })).toHaveTextContent(
      'Pay the water bill',
    );
  });

  it('moves a task due today into Do today when that rule is on', () => {
    rules = { dueToday: true, dueThisWeek: false };
    const due = task('t-3', 'Pay the water bill', { dueDate: todayIso });

    renderSections('list', [due]);
    expect(screen.getByRole('region', { name: 'Do today' })).toHaveTextContent(
      'Pay the water bill',
    );
  });
});
