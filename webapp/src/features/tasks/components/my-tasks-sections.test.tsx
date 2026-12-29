import type { Task } from '@coretask/types';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { setupUser } from '@/test/test-utils';

import { MyTasksSections } from './my-tasks-sections';

const place = vi.fn();

const update = vi.fn();

let asked: string[] = [];
let subtasks: Task[] = [];
/** A parent's own subtasks, where a test needs them to differ by parent. */
let subtasksOf: Record<string, Task[]> = {};
let rules = { dueToday: false, dueThisWeek: false };

vi.mock('../hooks/use-my-task-placements', () => ({
  useMyTaskPlacements: () => ({ data: [{ taskId: 't-2', bucket: 'TODAY' }] }),
  usePlaceMyTask: () => ({ mutate: place, isPending: false }),
  useMyTasksRules: () => ({ data: rules }),
}));
vi.mock('../hooks/use-tasks', () => ({
  useUpdateTask: () => ({ mutate: update, isPending: false }),
  useTaskSubtasks: (_workspaceId: string, taskId: string, enabled: boolean) => {
    if (enabled) asked.push(taskId);
    return {
      data: enabled ? (subtasksOf[taskId] ?? subtasks) : undefined,
      isLoading: false,
      isError: false,
    };
  },
}));
vi.mock('@/features/projects/hooks/use-projects', () => ({
  useProjects: () => ({
    data: {
      items: [
        { id: 'p-1', name: 'Maintenance', color: '#f00', visibility: 'PUBLIC' },
        { id: 'p-2', name: 'Payroll', color: '#0f0', visibility: 'PRIVATE' },
      ],
    },
  }),
}));

vi.mock('@/stores/auth.store', () => ({ useCurrentUser: () => ({ id: 'me' }) }));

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
    commentCount: 0,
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
        workspaceName="Texas Renters"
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
  update.mockReset();
  asked = [];
  subtasks = [];
  subtasksOf = {};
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

  const row = (name: RegExp) => screen.getByRole('row', { name });

  it('stacks them as sections of one table in the list layout', () => {
    renderSections('list');
    expect(screen.queryByLabelText('My tasks board')).not.toBeInTheDocument();
    expect(screen.getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
      'Name',
      'Due date',
      'Collaborators',
      'Projects',
      'Task visibility',
    ]);
    expect(screen.getByRole('rowgroup', { name: 'Do today' })).toHaveTextContent(
      'Replace the bulb',
    );
  });

  it('fills the columns, leaving the reader out of the collaborators', () => {
    const person = (id: string, name: string) => ({ id, name, email: '', avatarUrl: null });
    renderSections('list', [
      task('t-3', 'Pay the crew', {
        projectId: 'p-2',
        dueDate: '2020-12-14T00:00:00.000Z',
        collaborators: [person('me', 'Ernie A'), person('u-2', 'John Clavite')],
      }),
    ]);

    const late = row(/Pay the crew/);
    expect(within(late).getByText('Dec 14, 2020')).toHaveClass('text-destructive');
    expect(within(late).getByText('John Clavite')).toBeInTheDocument();
    expect(within(late).queryByText(/Ernie/)).not.toBeInTheDocument();
    expect(within(late).getByText('Payroll')).toBeInTheDocument();
    expect(within(late).getByText('Project members')).toBeInTheDocument();
    expect(within(row(/Leak under the sink/)).getByText('Texas Renters')).toBeInTheDocument();
  });

  it('counts the subtasks done and the comments beside the name', () => {
    renderSections('list', [
      task('t-1', 'Busy', { subtaskCount: 6, completedSubtaskCount: 2, commentCount: 1 }),
      task('t-2', 'Quiet'),
    ]);

    const busy = screen.getByTitle('Busy');
    expect(within(busy).getByTitle('2 of 6 subtasks done')).toHaveTextContent('2/6');
    expect(within(busy).getByTitle('1 comment')).toHaveTextContent('1');
    expect(screen.getByTitle('Quiet')).toHaveTextContent(/^Quiet$/);
  });

  it('changes a due date from its cell', async () => {
    const user = setupUser();
    renderSections('list');
    await user.click(
      screen.getByRole('button', { name: 'Due date for "Leak under the sink": none' }),
    );
    const day = screen.getAllByRole('gridcell')[10] as HTMLElement;
    await user.click(within(day).getByRole('button'));
    expect(update).toHaveBeenCalledWith({
      taskId: 't-1',
      payload: expect.objectContaining({ dueDate: expect.any(String) }),
    });
  });

  it('puts the due date under the name on a phone, in place of its column', async () => {
    const media = vi.spyOn(window, 'matchMedia').mockImplementation(
      (query) =>
        ({
          matches: query.includes('max-width'),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }) as unknown as MediaQueryList,
    );
    const user = setupUser();
    renderSections('list', [task('t-3', 'Pay the crew', { dueDate: '2020-12-14T00:00:00.000Z' })]);
    expect(media).toHaveBeenCalled();

    expect(screen.getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
      'Name',
      'Collaborators',
      'Projects',
      'Task visibility',
    ]);
    const name = screen.getByRole('rowheader', { name: /Pay the crew/ });
    expect(within(name).getByText('Dec 14, 2020')).toHaveClass('text-destructive');
    // A task without a date takes no second line.
    expect(screen.queryByRole('button', { name: /"Leak under the sink": none/ })).toBeNull();

    await user.click(within(name).getByRole('button', { name: /^Due date for "Pay the crew"/ }));
    const day = screen.getAllByRole('gridcell')[10] as HTMLElement;
    await user.click(within(day).getByRole('button'));
    expect(update).toHaveBeenCalledWith({
      taskId: 't-3',
      payload: expect.objectContaining({ dueDate: expect.any(String) }),
    });
  });

  it('lists a subtask of the reader’s as its own row, without its parent’s', () => {
    renderSections('list', [
      task('t-4', 'Edit the custom field', {
        parentTaskId: 't-9',
        parent: { id: 't-9', title: '17007 Maravillas Cove Drive' },
      }),
    ]);
    expect(row(/Edit the custom field/)).toHaveTextContent(
      '‹, subtask of 17007 Maravillas Cove Drive',
    );
    // The parent is somebody else's: named, never a row to complete or open.
    expect(
      screen.queryByRole('button', { name: 'Mark "17007 Maravillas Cove Drive" complete' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('rowgroup', { name: 'Recently assigned' })).toHaveTextContent(
      /^Recently assigned2/,
    );
  });

  it('keeps other people’s subtasks out until the arrow is clicked', async () => {
    const user = setupUser();
    subtasks = [
      task('s-1', 'Check', {
        assignee: { id: 'u-2', name: 'John Clavite', email: '', avatarUrl: null },
      }),
      task('s-2', 'Plan', { status: 'DONE' }),
    ];
    renderSections('list', [task('t-5', 'Review the CoreTask system', { subtaskCount: 2 })]);
    expect(screen.queryByText('Check')).not.toBeInTheDocument();
    expect(asked).toEqual([]);

    const arrow = screen.getByRole('button', { name: 'Subtasks of "Review the CoreTask system"' });
    await user.click(arrow);
    expect(screen.getByText('Check')).toBeInTheDocument();
    expect(screen.getByTitle('Assigned to John Clavite')).toBeInTheDocument();
    expect(new Set(asked)).toEqual(new Set(['t-5']));
    // Only the reader's own rows have a section to move between.
    expect(
      screen.queryByRole('button', { name: 'Move "Check" to another section' }),
    ).not.toBeInTheDocument();

    expect(screen.queryByText('Plan')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show 1 completed' }));
    expect(screen.getByText('Plan')).toBeInTheDocument();

    await user.click(arrow);
    expect(screen.queryByText('Check')).not.toBeInTheDocument();
  });

  it('lists open subtasks by due date, then finished ones by due date, at every depth', async () => {
    const user = setupUser();
    const day = (date: string) => `${date}T00:00:00.000Z`;
    // Stored order (position), which is neither open-first nor due date order.
    subtasksOf = {
      't-6': [
        task('s-1', 'Done early', { position: 0, status: 'DONE', dueDate: day('2026-01-05') }),
        task('s-2', 'Open undated', { position: 1 }),
        task('s-3', 'Open late', { position: 2, dueDate: day('2026-01-20') }),
        task('s-4', 'Done late', { position: 3, status: 'DONE', dueDate: day('2026-01-25') }),
        task('s-5', 'Open early', { position: 4, dueDate: day('2026-01-03'), subtaskCount: 5 }),
        task('s-6', 'Done undated', { position: 5, status: 'CANCELLED' }),
      ],
      // A subtask of a subtask.
      's-5': [
        task('n-1', 'Child undated', { position: 0 }),
        task('n-2', 'Child done later', {
          position: 1,
          status: 'DONE',
          dueDate: day('2026-01-02'),
        }),
        task('n-3', 'Child all day', { position: 2, dueDate: day('2026-01-04') }),
        task('n-4', 'Child at nine', {
          position: 3,
          dueDate: day('2026-01-04'),
          dueAt: '2026-01-04T09:00:00.000Z',
        }),
        task('n-5', 'Child done sooner', {
          position: 4,
          status: 'DONE',
          dueDate: day('2025-12-30'),
        }),
      ],
    };
    renderSections('list', [task('t-6', 'Open the branch', { subtaskCount: 6 })]);
    const titles = () =>
      within(screen.getByRole('rowgroup', { name: 'Recently assigned' }))
        .getAllByRole('rowheader')
        .map((header) => header.querySelector('button[title]')?.getAttribute('title'))
        // Only the subtasks: not the section's heading or its top-level rows.
        .filter((title) => title && !['Leak under the sink', 'Open the branch'].includes(title));

    await user.click(screen.getByRole('button', { name: 'Subtasks of "Open the branch"' }));
    expect(titles()).toEqual(['Open early', 'Open late', 'Open undated']);

    await user.click(screen.getByRole('button', { name: 'Show 3 completed' }));
    expect(titles()).toEqual([
      'Open early',
      'Open late',
      'Open undated',
      'Done early',
      'Done late',
      'Done undated',
    ]);

    await user.click(screen.getByRole('button', { name: 'Subtasks of "Open early"' }));
    await user.click(screen.getByRole('button', { name: 'Show 2 completed' }));
    expect(titles()).toEqual([
      'Open early',
      // Its own subtasks, under it: open by due date (a time before all day),
      // then finished by due date.
      'Child at nine',
      'Child all day',
      'Child undated',
      'Child done sooner',
      'Child done later',
      'Open late',
      'Open undated',
      'Done early',
      'Done late',
      'Done undated',
    ]);
  });

  it('leaves a task due today where it is while the Do today rule is off', () => {
    const due = task('t-3', 'Pay the water bill', { dueDate: todayIso });

    renderSections('list', [due]);
    expect(screen.getByRole('rowgroup', { name: 'Recently assigned' })).toHaveTextContent(
      'Pay the water bill',
    );
  });

  it('moves a task due today into Do today when that rule is on', () => {
    rules = { dueToday: true, dueThisWeek: false };
    const due = task('t-3', 'Pay the water bill', { dueDate: todayIso });

    renderSections('list', [due]);
    expect(screen.getByRole('rowgroup', { name: 'Do today' })).toHaveTextContent(
      'Pay the water bill',
    );
  });
});
