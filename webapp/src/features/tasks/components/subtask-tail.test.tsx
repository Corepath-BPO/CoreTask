import { TaskPriority, TaskStatus } from '@coretask/contracts';
import type { Task } from '@coretask/types';
import { describe, expect, it, vi } from 'vitest';

import { renderWithProviders, screen, setupUser } from '@/test/test-utils';

import { SubtaskTail } from './task-detail-dialog';

const baseSubtask: Task = {
  id: '019fc880-0000-7000-8000-000000000001',
  workspaceId: 'w',
  projectId: 'p',
  sectionId: 's',
  parentTaskId: 'parent',
  parentTicketId: null,
  title: 'Turn On Water',
  description: null,
  status: TaskStatus.TODO,
  priority: TaskPriority.NONE,
  position: 1000,
  startDate: null,
  startAt: null,
  dueDate: null,
  dueAt: null,
  completedAt: null,
  archivedAt: null,
  estimatedMinutes: null,
  recurrence: null,
  kind: 'TASK',
  tags: [],
  approvalStatus: null,
  assigneeId: null,
  assignee: null,
  teamId: null,
  team: null,
  createdById: 'u',
  subtaskCount: 0,
  completedSubtaskCount: 0,
  commentCount: 0,
  attachmentCount: 0,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const ada = { id: 'u-ada', name: 'Ada Lovelace', avatarUrl: null } as NonNullable<Task['assignee']>;

function renderTail(overrides: Partial<Task> = {}, { canEdit = true } = {}) {
  renderWithProviders(
    <SubtaskTail
      subtask={{ ...baseSubtask, ...overrides }}
      canEdit={canEdit}
      members={[{ user: { id: 'u-ada', name: 'Ada Lovelace', avatarUrl: null } }]}
      onSave={vi.fn()}
    />,
  );
}

describe('SubtaskTail', () => {
  it("writes the assignee's name on the row, not only their avatar", () => {
    renderTail({ assigneeId: ada.id, assignee: ada });

    expect(screen.getByText('Ada Lovelace')).toBeVisible();
  });

  it('names the assignee on a finished subtask, and to someone who cannot edit', () => {
    renderTail({ assigneeId: ada.id, assignee: ada, status: TaskStatus.DONE }, { canEdit: false });

    expect(screen.getByText('Ada Lovelace')).toBeVisible();
    expect(
      screen.getByRole('button', { name: 'Assignee for "Turn On Water": Ada Lovelace' }),
    ).toBeDisabled();
  });

  it('still opens the picker from the name', async () => {
    const user = setupUser();
    renderTail({ assigneeId: ada.id, assignee: ada });

    await user.click(screen.getByText('Ada Lovelace'));

    expect(await screen.findByRole('option', { name: 'No assignee' })).toBeInTheDocument();
  });

  it('offers to assign when nobody is', () => {
    renderTail();

    expect(screen.getByRole('button', { name: 'Assign "Turn On Water"' })).toBeInTheDocument();
    expect(screen.queryByText('Ada Lovelace')).not.toBeInTheDocument();
  });
});
