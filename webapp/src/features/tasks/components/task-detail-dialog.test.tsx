import { TASK_STATUSES, WorkspaceRole } from '@coretask/contracts';
import type { ProjectWorkItem, TaskDetail, WorkItemStateRef } from '@coretask/types';
import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TooltipProvider } from '@/components/ui/tooltip';
import type * as ClientModule from '@/lib/api/client';
import { queryClient } from '@/lib/api/query-client';
import { setupUser } from '@/test/test-utils';

/*
 * The panel against the requests it makes. Its status and priority come from
 * one endpoint, the rest of the task from another, and a change goes back to
 * whichever of the two knows the project's own names.
 */
const api = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  put: vi.fn(),
  delete: vi.fn(),
}));
vi.mock('@/lib/api/client', async (original) => ({
  ...(await original<typeof ClientModule>()),
  apiClient: api,
}));

// The regions around the field rows, each with requests of its own.
vi.mock('@/features/comments/components/comment-thread', () => ({ CommentThread: () => null }));
vi.mock('@/features/attachments/components/attachment-panel', () => ({
  AttachmentPanel: () => null,
}));
vi.mock('@/features/followers/components/collaborators-row', () => ({
  CollaboratorsRow: () => null,
}));
vi.mock('@/features/tags/components/task-tags-field', () => ({ TaskTagsField: () => null }));
vi.mock('./task-checklists', () => ({ TaskChecklists: () => null }));
vi.mock('./task-other-fields', () => ({ TaskOtherFields: () => null }));
vi.mock('./task-time-field', () => ({ TaskTimeField: () => null }));
vi.mock('./task-relations', () => ({ DependenciesField: () => null, TaskLikeButton: () => null }));

import { TaskDetailPanel } from './task-detail-dialog';

// The panel scrolls itself to the top on opening, which jsdom cannot do.
if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};

const WORKSPACE = 'ws-1';
const HOME = 'p-home';
const TASK = 't-1';

const statuses = [
  { id: 'st-todo', name: 'To Do', category: 'NOT_STARTED', colorToken: 'gray' },
  { id: 'st-waiting', name: 'Waiting on customer', category: 'BLOCKED', colorToken: 'violet' },
];
const priorities = [
  { id: 'pr-none', name: 'None', level: 0, colorToken: 'gray' },
  { id: 'pr-urgent', name: 'Urgent', level: 5, colorToken: 'rose' },
];

const detail = (overrides: Partial<TaskDetail> = {}) =>
  ({
    id: TASK,
    workspaceId: WORKSPACE,
    projectId: HOME,
    sectionId: null,
    title: 'Call back',
    description: null,
    status: 'BLOCKED',
    priority: 'CRITICAL',
    kind: 'TASK',
    tags: [],
    subtasks: [],
    otherProjects: [],
    subtaskCount: 0,
    completedSubtaskCount: 0,
    archivedAt: null,
    dueDate: null,
    startDate: null,
    assignee: null,
    team: null,
    project: null,
    section: null,
    ...overrides,
  }) as unknown as TaskDetail;

const workItem = (status: WorkItemStateRef, priority: WorkItemStateRef, type = 'TASK') =>
  ({
    id: TASK,
    type,
    workspaceId: WORKSPACE,
    projectId: HOME,
    title: 'Call back',
    status,
    priority,
    assignees: [],
    customFieldValues: [],
    tags: [],
    details:
      type === 'TICKET'
        ? { kind: 'TICKET', key: 'CORE-7', rawStatus: status.id, rawPriority: priority.id }
        : { kind: 'TASK', taskKind: 'TASK', rawStatus: 'BLOCKED', rawPriority: 'CRITICAL' },
  }) as unknown as ProjectWorkItem;

const itemUrl = (projectId = HOME) =>
  `/workspaces/${WORKSPACE}/projects/${projectId}/work-items/${TASK}`;

/** What the API says about the task; anything else it is asked has nothing in it. */
function serve({ task, item }: { task?: TaskDetail; item?: ProjectWorkItem | Promise<never> }) {
  api.get.mockImplementation(async (url: string) => {
    if (url.endsWith(`/tasks/${TASK}`)) {
      if (!task) throw new Error('No such task');
      return task;
    }
    if (url.includes('/work-items/')) return item;
    if (url.endsWith('/field-metadata')) {
      return {
        customFields: [],
        statuses,
        priorities,
        tags: [],
        sections: [],
        members: [],
        assignees: [],
      };
    }
    return [];
  });
  api.patch.mockImplementation(async (url: string) => (url.includes('/work-items/') ? item : task));
}

const renderPanel = (projectId?: string) =>
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <TaskDetailPanel
          workspaceId={WORKSPACE}
          taskId={TASK}
          projectId={projectId}
          onClose={vi.fn()}
          role={WorkspaceRole.OWNER}
        />
      </TooltipProvider>
    </QueryClientProvider>,
  );

const field = (name: 'Status' | 'Priority') => screen.findByRole('combobox', { name });
/** Opens a picker, once the reader's own standing in the project has let them. */
const open = async (user: ReturnType<typeof setupUser>, name: 'Status' | 'Priority') => {
  await waitFor(async () => expect(await field(name)).toBeEnabled());
  await user.click(await field(name));
};
const offered = () => screen.getAllByRole('option').map((option) => option.textContent);
/** What was sent, without the id each write is stamped with. */
const sent = () =>
  api.patch.mock.calls.map(([url, { correlationId: _, ...payload }]) => [url, payload]);

describe('the task panel’s status and priority', () => {
  beforeEach(() => queryClient.clear());

  it('read by the project’s own names, not the built-in ones they stand for', async () => {
    serve({ task: detail(), item: workItem(statuses[1]!, priorities[1]!) });
    renderPanel(HOME);

    expect(await field('Status')).toHaveTextContent('Waiting on customer');
    expect(await field('Priority')).toHaveTextContent('Urgent');
  });

  it('offer the project’s statuses, and save the one chosen by its id', async () => {
    const user = setupUser();
    serve({ task: detail(), item: workItem(statuses[0]!, priorities[0]!) });
    renderPanel(HOME);

    await open(user, 'Status');
    expect(offered()).toEqual(['To Do', 'Waiting on customer']);
    await user.click(screen.getByRole('option', { name: 'Waiting on customer' }));

    await waitFor(() => expect(sent()).toEqual([[itemUrl(), { statusId: 'st-waiting' }]]));
  });

  it('offer the workspace’s priorities, and say so when there is none', async () => {
    const user = setupUser();
    serve({ task: detail(), item: workItem(statuses[0]!, priorities[0]!) });
    renderPanel(HOME);

    expect(await field('Priority')).toHaveTextContent('No priority');
    await open(user, 'Priority');
    expect(offered()).toEqual(['No priority', 'Urgent']);
    await user.click(screen.getByRole('option', { name: 'Urgent' }));

    await waitFor(() => expect(sent()).toEqual([[itemUrl(), { priorityId: 'pr-urgent' }]]));
  });

  it('still name an archived one the task holds', async () => {
    const user = setupUser();
    const archived = { id: 'pr-old', name: 'Fire drill', colorToken: 'red' };
    serve({ task: detail(), item: workItem(statuses[0]!, archived) });
    renderPanel(HOME);

    expect(await field('Priority')).toHaveTextContent('Fire drill');
    await open(user, 'Priority');
    expect(offered()).toEqual(['No priority', 'Urgent', 'Fire drill']);
  });

  it('are the task’s own project’s where the page is over many, as My Tasks is', async () => {
    serve({ task: detail(), item: workItem(statuses[1]!, priorities[1]!) });
    renderPanel();

    expect(await field('Status')).toHaveTextContent('Waiting on customer');
  });

  it('save in the project on screen for a task only linked into it', async () => {
    const user = setupUser();
    serve({ task: detail(), item: workItem(statuses[0]!, priorities[0]!) });
    renderPanel('p-linked');

    await open(user, 'Status');
    await user.click(screen.getByRole('option', { name: 'Waiting on customer' }));

    await waitFor(() =>
      expect(sent()).toEqual([[itemUrl('p-linked'), { statusId: 'st-waiting' }]]),
    );
  });

  it('say nothing until the names are known, rather than the wrong thing', async () => {
    serve({ task: detail(), item: new Promise<never>(() => {}) });
    renderPanel(HOME);

    expect(await screen.findByText('Status')).toBeInTheDocument();
    expect(screen.queryByText('Blocked')).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Status' })).not.toBeInTheDocument();
  });

  it('keep the built-in lists on a task in no project', async () => {
    const user = setupUser();
    serve({ task: detail({ projectId: null }) });
    renderPanel();

    expect(await field('Status')).toHaveTextContent('Blocked');
    await open(user, 'Status');
    expect(screen.getAllByRole('option')).toHaveLength(TASK_STATUSES.length);
    await user.click(screen.getByRole('option', { name: 'Done' }));

    await waitFor(() =>
      expect(sent()).toEqual([[`/workspaces/${WORKSPACE}/tasks/${TASK}`, { status: 'DONE' }]]),
    );
  });

  it('keep a ticket’s own list, and save by its fixed name', async () => {
    const user = setupUser();
    serve({
      item: workItem(
        { id: 'TRIAGED', name: 'Triaged', colorToken: 'slate' },
        { id: 'LOW', name: 'Low', colorToken: 'blue' },
        'TICKET',
      ),
    });
    renderPanel(HOME);

    expect(await field('Status')).toHaveTextContent('Triaged');
    await open(user, 'Status');
    expect(offered()).not.toContain('Waiting on customer');
    await user.click(screen.getByRole('option', { name: 'Resolved' }));

    await waitFor(() => expect(sent()).toEqual([[itemUrl(), { statusId: 'RESOLVED' }]]));
  });
});

describe('the task panel’s subtasks', () => {
  beforeEach(() => queryClient.clear());

  const sub = (
    id: string,
    position: number,
    dueDate: string | null,
    dueAt: string | null = null,
  ) => ({
    id,
    title: id,
    status: 'TODO',
    position,
    dueDate: dueDate && `${dueDate}T00:00:00.000Z`,
    dueAt,
    subtaskCount: 0,
    completedSubtaskCount: 0,
    assignee: null,
  });
  const listed = () =>
    screen
      .getAllByRole('button', { name: /^Mark ".*" complete$/ })
      .map((button) => button.getAttribute('aria-label')!.replace(/^Mark "(.*)" complete$/, '$1'));

  it('are listed by due date, with the undated last, and re-order when one changes', async () => {
    const subtasks = [
      sub('No date', 0, null),
      sub('Next week', 1, '2027-01-05'),
      sub('Same day, all day', 2, '2026-12-30'),
      sub('Overdue', 3, '2026-12-20'),
      sub('Same day, 9am', 4, '2026-12-30', '2026-12-30T01:00:00.000Z'),
    ];
    serve({
      task: detail({ subtasks, subtaskCount: 5 } as unknown as Partial<TaskDetail>),
      item: workItem(statuses[0]!, priorities[0]!),
    });
    renderPanel(HOME);

    await waitFor(() =>
      expect(listed()).toEqual([
        'Overdue',
        'Same day, 9am',
        'Same day, all day',
        'Next week',
        'No date',
      ]),
    );

    // "Overdue" moves to next month; "No date" gets one: the list follows.
    const changed = subtasks.map((row) =>
      row.id === 'Overdue'
        ? sub('Overdue', 3, '2027-02-01')
        : row.id === 'No date'
          ? sub('No date', 0, '2026-12-29')
          : row,
    );
    serve({
      task: detail({ subtasks: changed, subtaskCount: 5 } as unknown as Partial<TaskDetail>),
      item: workItem(statuses[0]!, priorities[0]!),
    });
    await queryClient.invalidateQueries();

    await waitFor(() =>
      expect(listed()).toEqual([
        'No date',
        'Same day, 9am',
        'Same day, all day',
        'Next week',
        'Overdue',
      ]),
    );
  });
});
