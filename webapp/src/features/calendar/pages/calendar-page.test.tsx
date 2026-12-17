import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CalendarPage } from './calendar-page';

const navigate = vi.fn();

const task = (id: string, title: string, dueDate: string) => ({
  id,
  title,
  dueDate,
  status: 'TODO',
});
let tasks = [task('t-1', 'Renew the lease', '2026-10-14T00:00:00.000Z')];
const tickets = [
  {
    id: 'k-1',
    key: 'CORE-7',
    title: 'Boiler is loud',
    dueDate: '2026-10-14T00:00:00.000Z',
    status: 'OPEN',
  },
];
const projects = [{ id: 'p-1', key: 'RIV', name: 'Riverside', dueDate: '2026-10-20' }];

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  // An anchor with the URL the real Link would build, enough to read where it goes.
  Link: ({
    to,
    params,
    search,
    resetScroll: _resetScroll,
    children,
    ...rest
  }: {
    to: string;
    params?: { projectId: string };
    search?: Record<string, string>;
    resetScroll?: boolean;
    children?: ReactNode;
  }) => {
    const path = to.replace('$projectId', params?.projectId ?? '');
    const query = search ? `?${new URLSearchParams(search).toString()}` : '';
    return (
      <a href={`${path}${query}`} {...rest}>
        {children}
      </a>
    );
  },
}));
vi.mock('@/features/workspaces/hooks/use-workspaces', () => ({
  useActiveWorkspace: () => ({
    workspace: { id: 'ws-1', name: 'Acme', role: 'MEMBER' },
    isLoading: false,
  }),
}));
vi.mock('@/features/tasks/hooks/use-tasks', () => ({
  useTasks: () => ({ data: { items: tasks }, isLoading: false }),
}));
vi.mock('@/features/tickets/hooks/use-tickets', () => ({
  useTickets: () => ({ data: { items: tickets }, isLoading: false }),
}));
vi.mock('@/features/projects/hooks/use-projects', () => ({
  useProjects: () => ({ data: { items: projects }, isLoading: false }),
}));
vi.mock('@/features/tasks/components/task-detail-dialog', () => ({
  TaskDetailDialog: ({ taskId, onClose }: { taskId: string | null; onClose: () => void }) =>
    taskId ? (
      <div role="dialog" aria-label="Task">
        {taskId}
        <button type="button" onClick={onClose}>
          Close
        </button>
      </div>
    ) : null,
}));
vi.mock('@/features/tickets/components/ticket-detail-dialog', () => ({
  TicketDetailDialog: ({ idOrKey }: { idOrKey: string | null }) =>
    idOrKey ? (
      <div role="dialog" aria-label="Ticket">
        {idOrKey}
      </div>
    ) : null,
}));

beforeEach(() => {
  // Only the clock: Wednesday 14 October 2026.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 9, 14, 10));
  navigate.mockReset();
  tasks = [task('t-1', 'Renew the lease', '2026-10-14T00:00:00.000Z')];
});

afterEach(() => {
  vi.useRealTimers();
});

describe('CalendarPage', () => {
  it('links every entry on the month to the thing it is', () => {
    render(<CalendarPage />);

    // Tasks and tickets open over the month; a milestone is its project.
    expect(screen.getByRole('link', { name: 'Renew the lease' })).toHaveAttribute(
      'href',
      '/calendar?task=t-1',
    );
    expect(screen.getByRole('link', { name: 'Boiler is loud' })).toHaveAttribute(
      'href',
      '/calendar?ticket=CORE-7',
    );
    expect(screen.getByRole('link', { name: 'Riverside' })).toHaveAttribute(
      'href',
      '/projects/p-1/board',
    );
  });

  it('opens the task the URL names, and closing it returns to the bare month', () => {
    render(<CalendarPage taskId="t-1" />);

    expect(screen.getByRole('dialog', { name: 'Task' })).toHaveTextContent('t-1');
    expect(screen.queryByRole('dialog', { name: 'Ticket' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(navigate).toHaveBeenCalledWith({
      to: '/calendar',
      search: {},
      replace: true,
      resetScroll: false,
    });
  });

  it('opens the ticket the URL names', () => {
    render(<CalendarPage ticketKey="CORE-7" />);

    expect(screen.getByRole('dialog', { name: 'Ticket' })).toHaveTextContent('CORE-7');
  });

  it('still picks a day from its cell, and "+N more" lists all of that day', () => {
    tasks = ['Paint', 'Plumb', 'Wire', 'Tile', 'Roof'].map((title, index) =>
      task(`t-${index}`, title, '2026-10-21T00:00:00.000Z'),
    );
    render(<CalendarPage />);

    // Three on the month, the other two folded away.
    expect(screen.getByRole('link', { name: 'Wire' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Tile/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /\+2 more on .*October 21/ }));
    expect(screen.getAllByText('Tile')).toHaveLength(1);
    expect(screen.getByRole('link', { name: /Roof/ })).toHaveAttribute(
      'href',
      '/calendar?task=t-4',
    );

    fireEvent.click(screen.getByRole('button', { name: /October 20, 1 item$/ }));
    // The chip on the month and the entry in the day's list.
    expect(screen.getAllByRole('link', { name: /Riverside/ })).toHaveLength(2);
    expect(screen.queryByRole('link', { name: /Roof/ })).not.toBeInTheDocument();
  });
});
