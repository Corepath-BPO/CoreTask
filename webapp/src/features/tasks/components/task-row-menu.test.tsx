import { WorkItemType, WorkspaceRole } from '@coretask/contracts';
import type { Task } from '@coretask/types';
import { screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithProviders, setupUser } from '@/test/test-utils';

import { takeSubtaskInput } from '../lib/subtask-intent';
import { useTaskRowMenu, type TaskRowMenuExtras } from '../lib/task-row-menu-context';
import { TaskRowMenuProvider } from './task-row-menu';

const createTask = vi.fn();
const updateTask = vi.fn();
const deleteTask = vi.fn();
const runRule = vi.fn();

vi.mock('../hooks/use-tasks', () => ({
  useCreateTask: () => ({ mutate: createTask, isPending: false }),
  useUpdateTask: () => ({ mutate: updateTask, isPending: false }),
  useDeleteTask: () => ({ mutate: deleteTask, isPending: false }),
}));
vi.mock('@/features/projects/hooks/use-projects', () => ({
  useProject: () => ({ data: { id: 'p-1' } }),
}));
// The project's cap is project-access's own business; here the page's role stands.
vi.mock('@/features/projects/lib/project-access', () => ({
  roleForProjectItem: (_projectId: unknown, _project: unknown, role: WorkspaceRole) => role,
}));
let rules: { id: string; label: string }[] = [];
vi.mock('@/features/automations/hooks/use-automations', () => ({
  useManualRules: () => ({ data: rules }),
  useRunRule: () => ({ mutate: runRule, isPending: false }),
}));
vi.mock('./follow-up-task-dialog', () => ({
  FollowUpTaskDialog: ({ source }: { source: { title: string } }) => (
    <div role="dialog" aria-label="Create follow-up task">
      Follow-up to {source.title}
    </div>
  ),
}));

const task = (over: Partial<Task> = {}): Task =>
  ({
    id: 't-1',
    title: 'Fix the gate',
    description: '<p>Hinge is loose</p>',
    status: 'TODO',
    kind: 'TASK',
    priority: 'HIGH',
    projectId: 'p-1',
    sectionId: 's-1',
    parentTaskId: null,
    assigneeId: 'u-1',
    startDate: null,
    dueDate: '2026-12-20T00:00:00.000Z',
    subtaskCount: 0,
    completedSubtaskCount: 0,
    ...over,
  }) as Task;

/** A row as the views draw one: right-click opens the provider's menu. */
function Row({ row, extras }: { row: Task; extras?: TaskRowMenuExtras }) {
  const openMenu = useTaskRowMenu();
  return (
    <div data-testid="row" onContextMenu={(event) => openMenu?.(event, row, extras)}>
      <button type="button">{row.title}</button>
      <input aria-label="Name" defaultValue={row.title} />
    </div>
  );
}

function renderRow({
  row = task(),
  role = WorkspaceRole.MANAGER,
  extras,
  canEdit,
}: {
  row?: Task;
  role?: WorkspaceRole;
  extras?: TaskRowMenuExtras;
  canEdit?: boolean;
} = {}) {
  const onOpenTask = vi.fn();
  renderWithProviders(
    <TaskRowMenuProvider
      workspaceId="ws-1"
      role={role}
      onOpenTask={onOpenTask}
      {...(canEdit === undefined ? {} : { canEdit })}
    >
      <Row row={row} {...(extras ? { extras } : {})} />
    </TaskRowMenuProvider>,
  );
  return { onOpenTask };
}

async function rightClick(user: ReturnType<typeof setupUser>, target: Element) {
  await user.pointer({ keys: '[MouseRight]', target });
}

const itemNames = () =>
  screen.getAllByRole('menuitem').map((item) => item.textContent?.trim() ?? '');

beforeEach(() => {
  createTask.mockReset();
  updateTask.mockReset();
  deleteTask.mockReset();
  runRule.mockReset();
  rules = [];
});

describe('TaskRowMenuProvider', () => {
  it("opens Asana's row menu on right-click, Delete last", async () => {
    const user = setupUser();
    renderRow();

    await rightClick(user, screen.getByRole('button', { name: 'Fix the gate' }));

    expect(screen.getByRole('menu', { name: 'Actions for "Fix the gate"' })).toBeInTheDocument();
    expect(itemNames()).toEqual([
      'Duplicate task',
      'Create follow-up task',
      'Mark complete',
      'Add subtask',
      'Convert to',
      'Open task details',
      'Open in new tab',
      'Copy task link',
      'Delete task',
    ]);
  });

  it('deletes the task from the menu', async () => {
    const user = setupUser();
    renderRow();

    await rightClick(user, screen.getByTestId('row'));
    await user.click(screen.getByRole('menuitem', { name: 'Delete task' }));

    expect(deleteTask).toHaveBeenCalledWith('t-1');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('marks a task complete, and a completed one incomplete', async () => {
    const user = setupUser();
    renderRow({ row: task({ status: 'DONE' as Task['status'] }) });

    await rightClick(user, screen.getByTestId('row'));
    await user.click(screen.getByRole('menuitem', { name: 'Mark incomplete' }));

    expect(updateTask).toHaveBeenCalledWith({ taskId: 't-1', payload: { status: 'TODO' } });
  });

  it('duplicates the task right after the original', async () => {
    const user = setupUser();
    renderRow();

    await rightClick(user, screen.getByTestId('row'));
    await user.click(screen.getByRole('menuitem', { name: 'Duplicate task' }));

    expect(createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Fix the gate (copy)',
        description: '<p>Hinge is loose</p>',
        sectionId: 's-1',
        assigneeId: 'u-1',
        afterTaskId: 't-1',
      }),
    );
  });

  it('opens the follow-up dialog, which outlives the menu', async () => {
    const user = setupUser();
    renderRow();

    await rightClick(user, screen.getByTestId('row'));
    await user.click(screen.getByRole('menuitem', { name: 'Create follow-up task' }));

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Create follow-up task' })).toHaveTextContent(
      'Follow-up to Fix the gate',
    );
  });

  it('adds a subtask in place when the row can', async () => {
    const user = setupUser();
    const addSubtask = vi.fn();
    const { onOpenTask } = renderRow({ extras: { addSubtask } });

    await rightClick(user, screen.getByTestId('row'));
    await user.click(screen.getByRole('menuitem', { name: 'Add subtask' }));

    expect(addSubtask).toHaveBeenCalledOnce();
    expect(onOpenTask).not.toHaveBeenCalled();
  });

  it('otherwise opens the pane, asking it for the subtask input', async () => {
    const user = setupUser();
    const { onOpenTask } = renderRow();

    await rightClick(user, screen.getByTestId('row'));
    await user.click(screen.getByRole('menuitem', { name: 'Add subtask' }));

    expect(onOpenTask).toHaveBeenCalledWith('t-1');
    expect(takeSubtaskInput('t-1')).toBe(true);
    // Taken once: a later pane for the same task opens as usual.
    expect(takeSubtaskInput('t-1')).toBe(false);
  });

  it('copies a link that opens the task on this page', async () => {
    const user = setupUser();
    renderRow();

    await rightClick(user, screen.getByTestId('row'));
    await user.click(screen.getByRole('menuitem', { name: 'Copy task link' }));

    const copied = new URL(await navigator.clipboard.readText());
    expect(copied.searchParams.get('task')).toBe('t-1');
  });

  it("runs the project's manual rules on the task", async () => {
    rules = [{ id: 'r-1', label: 'Send to vendor' }];
    const user = setupUser();
    renderRow();

    await rightClick(user, screen.getByTestId('row'));
    screen.getByRole('menuitem', { name: 'Run rule' }).focus();
    await user.keyboard('{ArrowRight}');
    await user.click(await screen.findByRole('menuitem', { name: 'Send to vendor' }));

    expect(runRule).toHaveBeenCalledWith({ rule: rules[0], taskIds: ['t-1'] });
  });

  it('keeps Delete for managers, as the task route does', async () => {
    const user = setupUser();
    renderRow({ role: WorkspaceRole.MEMBER });

    await rightClick(user, screen.getByTestId('row'));

    expect(screen.getByRole('menuitem', { name: 'Duplicate task' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Delete task' })).not.toBeInTheDocument();
  });

  it('offers a reader only the ways to open it', async () => {
    const user = setupUser();
    renderRow({ role: WorkspaceRole.GUEST });

    await rightClick(user, screen.getByTestId('row'));

    expect(itemNames()).toEqual(['Open task details', 'Open in new tab', 'Copy task link']);
  });

  it("holds edits to the page's ceiling, whatever the role", async () => {
    const user = setupUser();
    renderRow({ canEdit: false });

    await rightClick(user, screen.getByTestId('row'));

    expect(screen.queryByRole('menuitem', { name: 'Duplicate task' })).not.toBeInTheDocument();
    // Delete answers to its own ceiling, which this page left alone.
    expect(screen.getByRole('menuitem', { name: 'Delete task' })).toBeInTheDocument();
  });

  it('gives a ticket row its links and no task actions', async () => {
    const user = setupUser();
    const ticket = { ...task(), workItem: { type: WorkItemType.TICKET } } as unknown as Task;
    renderRow({ row: ticket });

    await rightClick(user, screen.getByTestId('row'));

    expect(itemNames()).toEqual(['Open ticket details', 'Open in new tab', 'Copy ticket link']);
  });

  it('leaves a right-click in a field to the browser', async () => {
    const user = setupUser();
    renderRow();

    await rightClick(user, screen.getByRole('textbox', { name: 'Name' }));

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('opens the task from the menu', async () => {
    const user = setupUser();
    const { onOpenTask } = renderRow();

    await rightClick(user, screen.getByTestId('row'));
    await user.click(screen.getByRole('menuitem', { name: 'Open task details' }));

    expect(onOpenTask).toHaveBeenCalledWith('t-1');
  });
});
