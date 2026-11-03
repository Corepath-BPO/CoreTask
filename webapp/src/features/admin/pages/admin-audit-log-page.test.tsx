import { AdminAuditCategory, type ActivityAction, type ActivityEntity } from '@coretask/contracts';
import type { AdminAuditEntry, AdminSignIn } from '@coretask/types';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { setupUser } from '@/test/test-utils';

import type { AuditFilter } from '../api/admin.api';

import { AdminAuditLogPage } from './admin-audit-log-page';

const fetchNextPage = vi.fn();
const auditLogCsv = vi.fn();
const filters: AuditFilter[] = [];
let entries: AdminAuditEntry[] = [];
let hasNextPage = false;
let signIns: AdminSignIn[] = [];

vi.mock('@/features/workspaces/hooks/use-workspaces', () => ({
  useActiveWorkspace: () => ({ workspace: { id: 'ws-1', name: 'Acme' }, isLoading: false }),
}));

vi.mock('../api/admin.api', () => ({
  adminApi: { auditLogCsv: (...args: unknown[]) => auditLogCsv(...args) },
}));

vi.mock('../hooks/use-admin', () => ({
  useAdminMembers: () => ({
    data: [{ id: 'm-1', user: { id: 'u-ernie', name: 'Ernie Saavedra' } }],
  }),
  useAdminAuditLog: (_workspaceId: string, filter: AuditFilter) => {
    filters.push(filter);
    return {
      data: { pages: [{ items: entries, nextCursor: null }] },
      isLoading: false,
      hasNextPage,
      isFetchingNextPage: false,
      fetchNextPage,
    };
  },
  useAdminSignIns: () => ({ data: signIns, isLoading: false }),
}));

const entry = (overrides: Partial<AdminAuditEntry> = {}): AdminAuditEntry => ({
  id: 'a-1',
  workspaceId: 'ws-1',
  action: 'MEMBER_DEACTIVATED' as ActivityAction,
  entity: 'WORKSPACE_MEMBER' as ActivityEntity,
  entityId: 'u-pat',
  summary: 'Deactivated a member',
  metadata: { role: 'MEMBER', tasksReassigned: 2 },
  actor: { id: 'u-ernie', name: 'Ernie Saavedra', email: 'e@acme.test', avatarUrl: null },
  subject: { id: 'u-pat', name: 'Pat Member' },
  project: null,
  createdAt: new Date().toISOString(),
  ...overrides,
});

beforeEach(() => {
  fetchNextPage.mockReset();
  auditLogCsv.mockReset();
  filters.length = 0;
  entries = [entry()];
  hasNextPage = false;
  signIns = [];
});

describe('AdminAuditLogPage', () => {
  it('reads each change as a sentence, with its details on request', async () => {
    const user = setupUser();
    render(<AdminAuditLogPage />);

    expect(screen.getByText('Ernie Saavedra')).toBeInTheDocument();
    expect(screen.getByText('deactivated a member')).toBeInTheDocument();
    // Whose membership it was, which the summary alone does not say.
    expect(screen.getByText('· Pat Member')).toBeInTheDocument();
    expect(screen.queryByText(/tasksReassigned/)).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Details' }));
    expect(screen.getByText(/"tasksReassigned": 2/)).toBeInTheDocument();
  });

  /** "SAML" must not become "sAML" after the actor's name. */
  it('leaves a summary that starts with an acronym as it is', () => {
    entries = [entry({ summary: 'SAML sign-in turned on' })];
    render(<AdminAuditLogPage />);

    expect(screen.getByText('SAML sign-in turned on')).toBeInTheDocument();
  });

  it('starts at administration and widens to everything on request', async () => {
    const user = setupUser();
    render(<AdminAuditLogPage />);
    expect(filters.at(-1)).toEqual({ category: AdminAuditCategory.ADMIN });

    await user.click(screen.getByRole('combobox', { name: 'What to show' }));
    await user.click(screen.getByRole('option', { name: 'Everything' }));

    expect(filters.at(-1)).toMatchObject({ category: AdminAuditCategory.ALL });
  });

  it('filters by person', async () => {
    const user = setupUser();
    render(<AdminAuditLogPage />);

    await user.click(screen.getByRole('combobox', { name: 'Filter by person' }));
    await user.click(screen.getByRole('option', { name: 'Ernie Saavedra' }));

    expect(filters.at(-1)).toMatchObject({ actorId: 'u-ernie' });
  });

  it('loads older lines when there are more', async () => {
    hasNextPage = true;
    const user = setupUser();
    render(<AdminAuditLogPage />);

    await user.click(screen.getByRole('button', { name: 'Load more' }));
    expect(fetchNextPage).toHaveBeenCalled();
  });

  it('exports with the filters on screen', async () => {
    auditLogCsv.mockResolvedValue({ blob: new Blob(['x']), filename: 'a.csv', truncated: false });
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:x');
    globalThis.URL.revokeObjectURL = vi.fn();
    const user = setupUser();
    render(<AdminAuditLogPage />);

    await user.click(screen.getByRole('button', { name: 'Export CSV' }));
    expect(auditLogCsv).toHaveBeenCalledWith('ws-1', { category: AdminAuditCategory.ADMIN });
  });

  it('lists sign-ins with how and where they happened', async () => {
    signIns = [
      {
        sessionId: 's-1',
        user: { id: 'u-ernie', name: 'Ernie Saavedra', email: 'e@acme.test', avatarUrl: null },
        method: 'GOOGLE' as AdminSignIn['method'],
        startedAt: new Date().toISOString(),
        lastSeenAt: new Date().toISOString(),
        ipAddress: '203.0.113.7',
        userAgent:
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36',
        active: true,
      },
    ];
    const user = setupUser();
    render(<AdminAuditLogPage />);

    await user.click(screen.getByRole('tab', { name: 'Sign-ins' }));

    const table = screen.getByRole('table', { name: 'Sign-ins' });
    expect(table).toHaveTextContent('Google');
    expect(table).toHaveTextContent('Chrome on Windows');
    expect(table).toHaveTextContent('203.0.113.7');
    expect(table).toHaveTextContent('Signed in');
  });
});
