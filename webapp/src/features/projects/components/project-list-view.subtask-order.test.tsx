import { SystemField, WorkItemType } from '@coretask/contracts';
import type { ProjectFieldMetadata, ProjectWorkItem, Task } from '@coretask/types';
import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '@/test/test-utils';

import { ProjectListView } from './project-list-view';

const mocks = vi.hoisted(() => {
  const parent: Record<string, unknown> = {
    id: 't-1',
    type: 'TASK',
    workspaceId: 'ws-1',
    projectId: 'p-1',
    sectionId: 's-1',
    parentId: null,
    title: 'Move the office',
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
    subtaskCount: 5,
    completedSubtaskCount: 0,
    commentCount: 0,
    attachmentCount: 0,
    customFieldValues: [],
    details: { kind: 'TASK', estimatedMinutes: null, rawStatus: 'TODO', rawPriority: 'MEDIUM' },
    createdById: 'u-1',
    createdBy: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };

  const subtask = (
    id: string,
    title: string,
    position: number,
    dueDate: string | null,
    dueAt: string | null = null,
  ): Record<string, unknown> => ({
    id,
    workspaceId: 'ws-1',
    projectId: 'p-1',
    sectionId: 's-1',
    parentTaskId: 't-1',
    parentTicketId: null,
    title,
    description: null,
    status: 'TODO',
    priority: 'MEDIUM',
    position,
    startDate: null,
    startAt: null,
    dueDate,
    dueAt,
    completedAt: null,
    archivedAt: null,
    estimatedMinutes: null,
    assigneeId: null,
    assignee: null,
    createdById: 'u-1',
    subtaskCount: 0,
    completedSubtaskCount: 0,
    commentCount: 0,
    attachmentCount: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });

  return {
    items: [parent],
    // As the route returns them: stored order, which is not due date order.
    subtasks: [
      subtask('s-1', 'Book the van', 0, null),
      subtask('s-2', 'Pack the files', 1, '2026-03-10T00:00:00.000Z'),
      subtask('s-3', 'Return the keys', 2, '2026-03-04T00:00:00.000Z'),
      subtask('s-4', 'Call the movers', 3, '2026-03-04T00:00:00.000Z', '2026-03-04T09:30:00.000Z'),
      subtask('s-5', 'Label the boxes', 4, '2026-03-10T00:00:00.000Z'),
    ],
  };
});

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
  useSubtasks: (_workspaceId: string, _projectId: string, taskId: string, enabled: boolean) => ({
    data: enabled && taskId === 't-1' ? (mocks.subtasks as unknown as Task[]) : undefined,
    isLoading: false,
    isError: false,
  }),
  useFieldCatalog: () => ({ data: undefined, isLoading: false }),
  useAttachField: () => ({ mutate: vi.fn(), isPending: false }),
  useRemoveCustomField: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('../hooks/use-projects', () => ({
  useProject: () => ({ data: undefined }),
  useCreateSection: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useRenameSection: () => ({ mutate: vi.fn() }),
}));
vi.mock('@/features/tasks/hooks/use-tasks', () => ({
  useMoveTaskToSection: () => ({ mutate: vi.fn() }),
}));
vi.mock('@/features/work-items/hooks/use-work-item-permissions', () => ({
  useWorkItemPermissions: () => ({
    canCreate: false,
    canCreateSection: false,
    creatableTypes: [WorkItemType.TASK],
    comingSoonTypes: [],
  }),
}));
vi.mock('@/features/automations/components/section-automation-popover', () => ({
  SectionAutomationPopover: () => null,
}));

/** Every row's title, top to bottom. */
const rowTitles = () =>
  screen
    .getAllByRole('button', { name: /^Open "/ })
    .map((button) => button.getAttribute('aria-label')?.replace(/^Open "(.*)"$/, '$1'));

describe('ProjectListView expanded rows', { timeout: 15_000 }, () => {
  it('lists a task’s subtasks by due date, not stored order', () => {
    renderWithProviders(
      <ProjectListView
        workspaceId="ws-1"
        projectId="p-1"
        canEdit
        canArchive
        columns={[{ field: SystemField.TITLE, width: 320 }, { field: SystemField.DUE_DATE }]}
        onColumnsChange={vi.fn()}
        onOpenTask={vi.fn()}
      />,
    );
    expect(rowTitles()).toEqual(['Move the office']);

    fireEvent.click(screen.getByRole('button', { name: 'Show subtasks of "Move the office"' }));

    expect(rowTitles()).toEqual([
      'Move the office',
      // Mar 4: the one with a time first, then the all-day one.
      'Call the movers',
      'Return the keys',
      // Mar 10, both all-day: stored order.
      'Pack the files',
      'Label the boxes',
      // No date last.
      'Book the van',
    ]);
  });
});
