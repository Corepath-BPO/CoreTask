import { DndContext } from '@dnd-kit/core';
import { SortableContext } from '@dnd-kit/sortable';
import { TaskPriority, TaskStatus } from '@coretask/contracts';
import type { ProjectFieldMetadata, ProjectWorkItem, Task } from '@coretask/types';
import { describe, expect, it, vi } from 'vitest';

import { renderWithProviders, screen, setupUser } from '@/test/test-utils';

import { TaskCard } from './task-card';

const baseTask: Task = {
  id: '019fc880-0000-7000-8000-000000000001',
  workspaceId: 'w',
  projectId: 'p',
  sectionId: 's',
  parentTaskId: null,
  parentTicketId: null,
  title: 'Wire the dashboard summary endpoints',
  description: null,
  status: TaskStatus.IN_PROGRESS,
  priority: TaskPriority.HIGH,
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

/** `useSortable` needs a DndContext + SortableContext above it. */
function renderCard(overrides: Partial<Task> = {}, { draggable = true } = {}) {
  const onOpen = vi.fn();
  const task = { ...baseTask, ...overrides };

  renderWithProviders(
    <DndContext>
      <SortableContext items={[task.id]}>
        <TaskCard task={task} onOpen={onOpen} draggable={draggable} />
      </SortableContext>
    </DndContext>,
  );

  return { onOpen, task };
}

const daysFromNow = (days: number) => {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return date.toISOString();
};

describe('TaskCard', () => {
  it('shows the title and priority', () => {
    renderCard();

    expect(screen.getByText(baseTask.title)).toBeInTheDocument();
    expect(screen.getByText('High')).toBeInTheDocument();
  });

  it('hides the priority badge when there is none', () => {
    renderCard({ priority: TaskPriority.NONE });
    expect(screen.queryByText('None')).not.toBeInTheDocument();
  });

  /* A board card has the work item behind it, which knows the priority's own name. */
  const onBoard = (item: Pick<ProjectWorkItem, 'type' | 'priority'>): Partial<Task> =>
    ({ workItem: { details: { kind: item.type }, ...item } }) as Partial<Task>;

  it('names a priority as the workspace does', () => {
    renderCard({
      priority: TaskPriority.CRITICAL,
      ...onBoard({
        type: 'TASK',
        priority: { id: 'pr-urgent', name: 'Urgent', colorToken: 'rose' },
      }),
    });

    expect(screen.getByText('Urgent')).toBeInTheDocument();
    expect(screen.queryByText('Critical')).not.toBeInTheDocument();
  });

  it('shows no badge for a task whose priority is “None”', () => {
    renderCard({
      priority: TaskPriority.NONE,
      description: 'So the line the badge sits on is there',
      ...onBoard({ type: 'TASK', priority: { id: 'pr-none', name: 'None', colorToken: 'gray' } }),
    });

    expect(screen.getByLabelText('Has a description')).toBeInTheDocument();
    expect(screen.queryByText('None')).not.toBeInTheDocument();
  });

  it('leaves a ticket’s priority as it was', () => {
    renderCard({
      priority: 'URGENT' as TaskPriority,
      ...onBoard({ type: 'TICKET', priority: { id: 'URGENT', name: 'Urgent', colorToken: 'red' } }),
    });

    expect(screen.getByText('Urgent')).not.toHaveAttribute('title');
  });

  it('shows subtask progress only when there are subtasks', () => {
    renderCard({ subtaskCount: 3, completedSubtaskCount: 1 });
    expect(screen.getByText('1/3')).toBeInTheDocument();
  });

  it('counts a relative due date down while the task is open', () => {
    renderCard({ dueDate: daysFromNow(2) });
    expect(screen.getByText('In 2d')).toBeInTheDocument();
  });

  it('calls out an overdue task', () => {
    renderCard({ dueDate: daysFromNow(-3) });
    expect(screen.getByText('3d overdue')).toBeInTheDocument();
  });

  /**
   * A finished task is never "overdue" — the deadline stopped mattering when it
   * was completed, and saying otherwise made done columns look like failures.
   */
  it('shows a plain date rather than an overdue countdown once done', () => {
    renderCard({ status: TaskStatus.DONE, dueDate: daysFromNow(-3) });

    expect(screen.queryByText(/overdue/i)).not.toBeInTheDocument();
    expect(screen.getByText(/^[A-Z][a-z]{2} \d{1,2}$/)).toBeInTheDocument();
  });

  /**
   * Rendered with dragging off on purpose.
   *
   * dnd-kit's PointerSensor calls `preventDefault()` on `pointerdown`, and
   * `userEvent` faithfully suppresses the follow-up click — so a drag-enabled
   * card can never be "clicked" in jsdom. Real browsers still deliver the
   * click, which was confirmed by hand against the running app; a Playwright
   * spec is the right place to cover the drag-enabled path.
   *
   * The handler wiring is identical either way, which is what this asserts.
   */
  it('opens the task when the title is activated', async () => {
    const user = setupUser();
    const { onOpen, task } = renderCard({}, { draggable: false });

    await user.click(screen.getByText(task.title));
    expect(onOpen).toHaveBeenCalledWith(task.id);
  });

  it('is reachable by keyboard', async () => {
    const user = setupUser();
    const { onOpen, task } = renderCard({}, { draggable: false });

    await user.tab();
    await user.keyboard('{Enter}');
    expect(onOpen).toHaveBeenCalledWith(task.id);
  });

  it('renders the assignee monogram', () => {
    renderCard({
      assignee: { id: 'u1', name: 'Maya Okafor', email: 'maya@coretask.dev', avatarUrl: null },
    });

    expect(screen.getByText('MO')).toBeInTheDocument();
  });

  it('draws the chosen card fields as label and value lines', () => {
    const metadata = {
      customFields: [
        {
          id: 'f-sev',
          projectId: 'p',
          name: 'Severity',
          description: null,
          type: 'SINGLE_SELECT',
          isRequired: false,
          notifyOnChange: false,
          isArchived: false,
          position: 1,
          settings: {},
          options: [
            {
              id: 'o-high',
              label: 'High',
              colorToken: 'red',
              customColor: null,
              position: 1,
              isArchived: false,
            },
          ],
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      statuses: [],
      priorities: [],
      tags: [],
      sections: [],
      members: [],
    } as unknown as ProjectFieldMetadata;
    const task = {
      ...baseTask,
      // No priority badge, so "High" below is the field's chip alone.
      priority: TaskPriority.NONE,
      estimatedMinutes: 90,
      customFieldValues: [
        {
          customFieldId: 'f-sev',
          text: null,
          number: null,
          date: null,
          checkbox: null,
          optionIds: ['o-high'],
          userIds: [],
        },
      ],
    } as Task;

    renderWithProviders(
      <DndContext>
        <SortableContext items={[task.id]}>
          <TaskCard
            task={task}
            onOpen={vi.fn()}
            cardFields={['estimatedMinutes', 'custom:f-sev']}
            metadata={metadata}
          />
        </SortableContext>
      </DndContext>,
    );

    expect(screen.getByText('Estimate')).toBeInTheDocument();
    expect(screen.getByText('90m')).toBeInTheDocument();
    expect(screen.getByText('Severity')).toBeInTheDocument();
    expect(screen.getByText('High')).toBeInTheDocument();
  });

  it('shows no card fields when none are chosen', () => {
    renderCard();

    expect(screen.queryByText('Estimate')).not.toBeInTheDocument();
  });
});
