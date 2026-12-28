import { TICKET_PRIORITIES, TICKET_STATUSES } from '@coretask/contracts';
import type { ProjectFieldMetadata, ProjectWorkItem, Task } from '@coretask/types';
import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { resolveColor } from '@/features/colors/lib/color-tokens';
import { toWorkItemRow } from '@/features/work-items/lib/work-item-row';
import { renderWithProviders, setupUser } from '@/test/test-utils';

import { PriorityCell, StatusCell } from './system-cells';

const statuses = [
  { id: 'st-todo', name: 'To Do', category: 'NOT_STARTED', colorToken: 'gray' },
  { id: 'st-waiting', name: 'Waiting on customer', category: 'BLOCKED', colorToken: 'violet' },
  { id: 'st-done', name: 'Done', category: 'COMPLETED', colorToken: 'emerald' },
];
const priorities = [
  { id: 'pr-none', name: 'None', level: 0, colorToken: 'gray' },
  { id: 'pr-high', name: 'High', level: 3, colorToken: 'orange' },
  { id: 'pr-urgent', name: 'Urgent', level: 5, colorToken: 'rose' },
];
const metadata: ProjectFieldMetadata = {
  customFields: [],
  statuses,
  priorities,
  tags: [],
  sections: [],
  assignees: [],
  members: [],
};

const item = (overrides: Partial<ProjectWorkItem> = {}) =>
  toWorkItemRow({
    id: 't-1',
    type: 'TASK',
    title: 'Call back',
    status: statuses[1],
    priority: priorities[2],
    assignees: [],
    customFieldValues: [],
    tags: [],
    details: {
      kind: 'TASK',
      taskKind: 'TASK',
      approvalStatus: null,
      estimatedMinutes: null,
      rawStatus: 'BLOCKED',
      rawPriority: 'CRITICAL',
    },
    ...overrides,
  } as ProjectWorkItem);

const ticket = () =>
  item({
    type: 'TICKET',
    status: { id: 'TRIAGED', name: 'Triaged', colorToken: 'slate' },
    priority: { id: 'URGENT', name: 'Urgent', colorToken: 'red' },
    details: {
      kind: 'TICKET',
      key: 'CORE-7',
      number: 7,
      ticketType: 'BUG',
      severity: 'MAJOR',
      reporter: null,
      rawStatus: 'TRIAGED',
      rawPriority: 'URGENT',
      resolvedAt: null,
      closedAt: null,
    },
  } as Partial<ProjectWorkItem>);

function renderCell(
  Cell: typeof StatusCell,
  task: Task,
  overrides: { metadata?: ProjectFieldMetadata | undefined; canEdit?: boolean } = {},
) {
  const onSave = vi.fn();
  renderWithProviders(
    <Cell
      task={task}
      metadata={metadata}
      canEdit
      onSave={onSave}
      onOpenTask={vi.fn()}
      {...overrides}
    />,
  );
  return onSave;
}

const cell = (field: 'status' | 'priority') =>
  screen.getByRole('button', { name: `${field} for "Call back"` });
const offered = () => screen.getAllByRole('option').map((option) => option.textContent);
const option = (name: string) => screen.getByRole('option', { name });

describe('a task’s status and priority in the List', () => {
  it('reads by the names and colours the project gave them', () => {
    renderCell(StatusCell, item());
    renderCell(PriorityCell, item());

    const badge = (name: string) => screen.getByText(name).parentElement;
    expect(badge('Waiting on customer')).toHaveStyle({
      backgroundColor: resolveColor({ colorToken: 'violet' }, 'light').surface,
    });
    expect(badge('Urgent')).toHaveStyle({
      backgroundColor: resolveColor({ colorToken: 'rose' }, 'light').surface,
    });
    // The built-in values they stand for.
    expect(screen.queryByText('Blocked')).not.toBeInTheDocument();
    expect(screen.queryByText('Critical')).not.toBeInTheDocument();
  });

  it('offers the project’s own statuses and saves the one chosen', async () => {
    const user = setupUser();
    const onSave = renderCell(StatusCell, item({ status: statuses[0]! }));

    await user.click(cell('status'));
    expect(offered()).toEqual(['To Do', 'Waiting on customer', 'Done']);
    await user.click(option('Waiting on customer'));

    expect(onSave).toHaveBeenCalledExactlyOnceWith({ status: 'st-waiting' });
  });

  it('offers the workspace’s priorities, having none among them', async () => {
    const user = setupUser();
    const onSave = renderCell(PriorityCell, item());

    await user.click(cell('priority'));
    expect(offered()).toEqual(['No priority', 'High', 'Urgent']);
    await user.click(option('High'));

    expect(onSave).toHaveBeenCalledExactlyOnceWith({ priority: 'pr-high' });
  });

  it('leaves the cell of a task with no priority empty', () => {
    renderCell(PriorityCell, item({ priority: priorities[0]! }));

    expect(cell('priority')).toBeEmptyDOMElement();
  });

  it('still names an archived one the task holds, and lets it stay', async () => {
    const user = setupUser();
    const archived = { id: 'st-legal', name: 'With legal', colorToken: 'amber' };
    const onSave = renderCell(StatusCell, item({ status: archived }));

    expect(screen.getByText('With legal')).toBeInTheDocument();

    await user.click(cell('status'));
    expect(offered()).toEqual(['To Do', 'Waiting on customer', 'Done', 'With legal']);
    expect(option('With legal')).toHaveAttribute('data-state', 'checked');
    await user.click(option('With legal'));

    expect(onSave).not.toHaveBeenCalled();
  });

  it.each([
    ['only the built-in value', 'TODO'],
    ['the workspace’s status, which its project has since copied', 'st-workspace-todo'],
  ])('lists a status once for a task holding %s', async (_, id) => {
    const user = setupUser();
    renderCell(StatusCell, item({ status: { id, name: 'To Do', colorToken: 'gray' } }));

    await user.click(cell('status'));

    expect(offered()).toEqual(['To Do', 'Waiting on customer', 'Done']);
    expect(option('To Do')).toHaveAttribute('data-state', 'checked');
  });

  it('reads the same on a subtask row, which has no work item behind it', () => {
    const { workItem, ...subtask } = item();
    renderCell(StatusCell, { ...subtask, statusRef: workItem.status! });
    renderCell(PriorityCell, { ...subtask, priorityRef: workItem.priority! });

    expect(screen.getByText('Waiting on customer')).toBeInTheDocument();
    expect(screen.getByText('Urgent')).toBeInTheDocument();
  });

  it('offers the built-in list until the project’s has loaded', async () => {
    const user = setupUser();
    const onSave = renderCell(StatusCell, item({ status: statuses[0]! }), { metadata: undefined });

    await user.click(cell('status'));
    expect(offered()).toContain('In Progress');
    await user.click(option('Done'));

    expect(onSave).toHaveBeenCalledExactlyOnceWith({ status: 'DONE' });
  });

  it('shows the name and no picker to somebody who cannot edit', () => {
    renderCell(StatusCell, item(), { canEdit: false });

    expect(screen.getByText('Waiting on customer')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('a ticket’s status and priority in the List', () => {
  it('keep their own fixed statuses, whatever the project calls its tasks’', async () => {
    const user = setupUser();
    const onSave = renderCell(StatusCell, ticket());
    expect(screen.getByText('Triaged')).toBeInTheDocument();

    await user.click(cell('status'));
    expect(screen.getAllByRole('option')).toHaveLength(TICKET_STATUSES.length);
    await user.click(option('Resolved'));

    expect(onSave).toHaveBeenCalledExactlyOnceWith({ status: 'RESOLVED' });
  });

  it('keep their own fixed priorities too', async () => {
    const user = setupUser();
    const onSave = renderCell(PriorityCell, ticket());

    await user.click(cell('priority'));
    expect(screen.getAllByRole('option')).toHaveLength(TICKET_PRIORITIES.length);
    await user.click(option('Low'));

    expect(onSave).toHaveBeenCalledExactlyOnceWith({ priority: 'LOW' });
  });
});
