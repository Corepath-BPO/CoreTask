import type { AsanaSyncChange, AsanaSyncStatus } from '@coretask/types';
import { render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { setupUser } from '@/test/test-utils';

import { AdminAppsPage } from './admin-apps-page';

const update = vi.fn();
const retry = vi.fn();
const dismiss = vi.fn();
const discard = vi.fn();
let status: AsanaSyncStatus;
let changes: AsanaSyncChange[] = [];

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children, ...props }: { to: string; children: ReactNode }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}));

vi.mock('@/features/workspaces/hooks/use-workspaces', () => ({
  useActiveWorkspace: () => ({ workspace: { id: 'ws-1', name: 'Acme' }, isLoading: false }),
}));

vi.mock('../hooks/use-asana-sync', () => ({
  useAsanaSync: () => ({ data: status, isLoading: false }),
  useAsanaSyncChanges: () => ({ data: changes, isLoading: false }),
  useUpdateAsanaSync: () => ({ mutate: update, isPending: false }),
  useRetryAsanaChange: () => ({ mutate: retry, isPending: false }),
  useDismissAsanaChange: () => ({ mutate: dismiss, isPending: false }),
  useDiscardPendingAsanaChanges: () => ({ mutate: discard, isPending: false }),
}));

function syncStatus(overrides: Partial<AsanaSyncStatus['toAsana']> = {}): AsanaSyncStatus {
  return {
    available: true,
    reason: null,
    fromAsana: {
      enabled: true,
      lastPolledAt: '2026-11-03T12:00:00Z',
      lastChangeAt: null,
      changesToday: 4,
      lastError: null,
    },
    toAsana: {
      enabled: false,
      allProjects: false,
      projectIds: [],
      enabledBy: null,
      enabledAt: null,
      lastSentAt: null,
      sentToday: 0,
      lastError: null,
      lastErrorAt: null,
      counts: { pending: 0, failed: 0, conflict: 0, skipped: 0 },
      ...overrides,
    },
    projects: [
      { id: 'p-test', name: 'Test project', archived: false },
      { id: 'p-live', name: 'Leasing', archived: false },
    ],
  };
}

beforeEach(() => {
  for (const mock of [update, retry, dismiss, discard]) mock.mockReset();
  status = syncStatus();
  changes = [];
});

describe('AdminAppsPage', () => {
  it('starts off, and cannot be switched on before a project is chosen', () => {
    render(<AdminAppsPage />);

    const toggle = screen.getByRole('switch', { name: 'Send changes made here to Asana' });
    expect(toggle).not.toBeChecked();
    expect(toggle).toBeDisabled();
    expect(screen.getByText('On')).toBeInTheDocument();
  });

  it('switches on for the projects chosen, once confirmed', async () => {
    const user = setupUser();
    render(<AdminAppsPage />);

    await user.click(screen.getByRole('checkbox', { name: 'Test project' }));
    await user.click(screen.getByRole('switch', { name: 'Send changes made here to Asana' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/1 project will change in Asana/)).toBeInTheDocument();
    expect(update).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole('button', { name: 'Start sending' }));
    expect(update).toHaveBeenCalledWith(
      {
        enabled: true,
        allProjects: false,
        projectIds: ['p-test'],
      },
      expect.anything(),
    );
  });

  it('cannot be switched on while live sync from Asana is off', () => {
    status = syncStatus({ projectIds: ['p-test'] });
    status.fromAsana.enabled = false;
    render(<AdminAppsPage />);

    expect(screen.getByRole('switch', { name: 'Send changes made here to Asana' })).toBeDisabled();
    expect(screen.getByText('Switch live sync on first.')).toBeInTheDocument();
  });

  it('offers to discard what was held while it was off', async () => {
    const user = setupUser();
    status = syncStatus({
      projectIds: ['p-test'],
      counts: { pending: 3, failed: 0, conflict: 0, skipped: 0 },
    });
    render(<AdminAppsPage />);

    expect(screen.getByText(/3 changes are held while sending is off/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Discard them' }));
    expect(discard).toHaveBeenCalled();
  });

  it('lists a refused change with its reason, to try again or dismiss', async () => {
    const user = setupUser();
    status = syncStatus({ enabled: true, projectIds: ['p-test'] });
    changes = [
      {
        id: 'c-1',
        kind: 'UPDATE_TASK',
        status: 'FAILED',
        fields: ['assignee', 'due'],
        reason: 'Asana /tasks/1 failed (403): Forbidden',
        detail: null,
        task: { id: 't-1', title: 'Renew lease' },
        project: { id: 'p-test', name: 'Test project' },
        actor: { id: 'u-1', name: 'Maria Lopez' },
        attempts: 1,
        createdAt: '2026-11-03T12:00:00Z',
        sentAt: '2026-11-03T12:00:03Z',
        nextAttemptAt: null,
      },
    ];
    render(<AdminAppsPage />);

    const list = screen.getByRole('list', { name: 'Changes for Asana' });
    expect(within(list).getByText('Refused')).toBeInTheDocument();
    expect(within(list).getByText('Renew lease')).toBeInTheDocument();
    expect(
      within(list).getByText(/Changed the assignee, due date by Maria Lopez/),
    ).toBeInTheDocument();
    expect(within(list).getByText('Asana /tasks/1 failed (403): Forbidden')).toBeInTheDocument();

    await user.click(within(list).getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalledWith('c-1');
    await user.click(within(list).getByRole('button', { name: 'Dismiss' }));
    expect(dismiss).toHaveBeenCalledWith('c-1');
  });

  it('names custom fields, tags and files in words', () => {
    status = syncStatus({ enabled: true, projectIds: ['p-test'] });
    const base = {
      status: 'PENDING' as const,
      reason: null,
      detail: null,
      task: { id: 't-1', title: 'Renew lease' },
      project: { id: 'p-test', name: 'Test project' },
      actor: null,
      attempts: 0,
      createdAt: '2026-11-04T12:00:00Z',
      sentAt: null,
      nextAttemptAt: '2026-11-04T12:00:02Z',
    };
    changes = [
      { ...base, id: 'c-1', kind: 'UPDATE_TASK', fields: ['custom:f-1', 'custom:f-2', 'tags'] },
      { ...base, id: 'c-2', kind: 'ADD_ATTACHMENT', fields: [] },
    ];
    render(<AdminAppsPage />);

    const list = screen.getByRole('list', { name: 'Changes for Asana' });
    expect(within(list).getByText(/Changed the custom fields, tags/)).toBeInTheDocument();
    expect(within(list).getByText(/Attached a file/)).toBeInTheDocument();
  });

  it('says where syncing happens in a workspace without the import', () => {
    status = {
      ...syncStatus(),
      available: false,
      reason: 'Nothing in this workspace came from Asana.',
    };
    render(<AdminAppsPage />);

    expect(screen.getByText('Asana sync is not set up here')).toBeInTheDocument();
    expect(screen.getByText('Nothing in this workspace came from Asana.')).toBeInTheDocument();
  });
});
