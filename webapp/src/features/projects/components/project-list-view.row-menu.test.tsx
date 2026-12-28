import { SystemField, WorkItemType, WorkspaceRole } from '@coretask/contracts';
import type { ProjectFieldMetadata, ProjectWorkItem } from '@coretask/types';
import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { TaskRowMenuProvider } from '@/features/tasks/components/task-row-menu';
import { renderWithProviders, setupUser } from '@/test/test-utils';

import type * as ProjectAccessModule from '../lib/project-access';
import { ProjectListView } from './project-list-view';

const mocks = vi.hoisted(() => ({
  items: [
    {
      id: 't-1',
      type: 'TASK',
      workspaceId: 'ws-1',
      projectId: 'p-1',
      sectionId: 's-1',
      parentId: null,
      title: 'Fix the gate',
      description: null,
      position: 1,
      status: { id: 'TODO', name: 'To do', colorToken: 'slate' },
      priority: { id: 'MEDIUM', name: 'Medium', colorToken: 'amber' },
      assignees: [],
      startDate: null,
      startAt: null,
      dueDate: null,
      dueAt: null,
      completedAt: null,
      archivedAt: null,
      subtaskCount: 0,
      completedSubtaskCount: 0,
      commentCount: 0,
      attachmentCount: 0,
      customFieldValues: [],
      details: { kind: 'TASK', estimatedMinutes: null, rawStatus: 'TODO', rawPriority: 'MEDIUM' },
      createdById: 'u-1',
      createdBy: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  ],
  deleteMutate: vi.fn(),
}));

const metadata: ProjectFieldMetadata = {
  customFields: [],
  statuses: [],
  priorities: [],
  tags: [],
  sections: [{ id: 's-1', name: 'To do' }],
  assignees: [],
  members: [],
};

vi.mock('@/features/work-items/hooks/use-project-work-items', () => ({
  useProjectWorkItems: () => ({
    data: { items: mocks.items as unknown as ProjectWorkItem[], nextCursor: null },
    isLoading: false,
    isError: false,
  }),
  useCreateProjectWorkItem: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateProjectWorkItem: () => ({ mutate: vi.fn(), isPending: false }),
  useBulkUpdateWorkItems: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('../hooks/use-project-views', () => ({
  useFieldMetadata: () => ({ data: metadata }),
  useSetCustomFieldValue: () => ({ mutate: vi.fn() }),
  useSubtasks: () => ({ data: [], isLoading: false, isError: false }),
  useFieldCatalog: () => ({ data: undefined, isLoading: false }),
  useAttachField: () => ({ mutate: vi.fn(), isPending: false }),
  useRemoveCustomField: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('../hooks/use-projects', () => ({
  useProject: () => ({ data: { id: 'p-1' } }),
  useCreateSection: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useRenameSection: () => ({ mutate: vi.fn() }),
}));
// The project's cap is project-access's own business; here the page's role stands.
vi.mock('../lib/project-access', async (importOriginal) => ({
  ...(await importOriginal<typeof ProjectAccessModule>()),
  roleForProjectItem: (_projectId: unknown, _project: unknown, role: WorkspaceRole) => role,
}));
vi.mock('@/features/tasks/hooks/use-tasks', () => ({
  useMoveTaskToSection: () => ({ mutate: vi.fn() }),
  useCreateTask: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateTask: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteTask: () => ({ mutate: mocks.deleteMutate, isPending: false }),
}));
vi.mock('@/features/work-items/hooks/use-work-item-permissions', () => ({
  useWorkItemPermissions: () => ({
    canCreate: true,
    canCreateSection: true,
    creatableTypes: [WorkItemType.TASK],
    comingSoonTypes: [],
  }),
}));
vi.mock('@/features/automations/components/section-automation-popover', () => ({
  SectionAutomationPopover: () => null,
}));

const rowOf = (title: string) =>
  screen.getByRole('button', { name: `Open "${title}"` }).closest('tr') as HTMLTableRowElement;

function renderList() {
  const onOpenTask = vi.fn();
  const onSettingsChange = vi.fn();
  renderWithProviders(
    <TaskRowMenuProvider workspaceId="ws-1" role={WorkspaceRole.MANAGER} onOpenTask={onOpenTask}>
      <ProjectListView
        workspaceId="ws-1"
        projectId="p-1"
        canEdit
        canArchive
        columns={[{ field: SystemField.TITLE, width: 320 }, { field: SystemField.ASSIGNEE }]}
        onColumnsChange={vi.fn()}
        onSettingsChange={onSettingsChange}
        onOpenTask={onOpenTask}
      />
    </TaskRowMenuProvider>,
  );
  return { onOpenTask, onSettingsChange };
}

describe('ProjectListView row menu', { timeout: 15_000 }, () => {
  it('deletes a task from its right-click menu', async () => {
    const user = setupUser();
    renderList();

    await user.pointer({ keys: '[MouseRight]', target: rowOf('Fix the gate') });
    await user.click(screen.getByRole('menuitem', { name: 'Delete task' }));

    expect(mocks.deleteMutate).toHaveBeenCalledWith('t-1');
  });

  it('adds a subtask in the row, opening its add line with the caret in it', async () => {
    const user = setupUser();
    const { onOpenTask } = renderList();

    await user.pointer({ keys: '[MouseRight]', target: rowOf('Fix the gate') });
    await user.click(screen.getByRole('menuitem', { name: 'Add subtask' }));

    const input = await screen.findByRole('textbox', { name: 'New task in Fix the gate' });
    await waitFor(() => expect(input).toHaveFocus());
    expect(onOpenTask).not.toHaveBeenCalled();
    // Opened for its first subtask, the row can be shut again.
    expect(
      screen.getByRole('button', { name: 'Hide subtasks of "Fix the gate"' }),
    ).toBeInTheDocument();
  });
});

describe('ProjectListView column menu', { timeout: 15_000 }, () => {
  it('opens the filters with a row for the column, and filters by nothing yet', async () => {
    const user = setupUser();
    const { onSettingsChange } = renderList();
    const filterByAssignee = async () => {
      await user.click(screen.getByRole('button', { name: 'Show options for Assignee column' }));
      await user.click(screen.getByRole('menuitem', { name: 'Filter' }));
    };

    await filterByAssignee();
    const row = await screen.findByRole('group', { name: 'Filter' });
    expect(within(row).getByRole('button', { name: 'Field' })).toHaveTextContent('Assignee');
    // A person not chosen yet is not a filter: the API refuses one.
    expect(onSettingsChange).not.toHaveBeenCalled();

    // Left unfinished it goes with the menu, and the column offers it again.
    await user.keyboard('{Escape}');
    await filterByAssignee();
    expect(await screen.findAllByRole('group', { name: 'Filter' })).toHaveLength(1);
  });
});
