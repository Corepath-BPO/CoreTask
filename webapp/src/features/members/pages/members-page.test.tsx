import { WorkspaceRole } from '@coretask/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAuthStore } from '@/stores/auth.store';
import { setupUser } from '@/test/test-utils';

import { MembersPage } from './members-page';

const WORKSPACE = '019fc880-0000-7000-8000-000000000000';
const ME = '019fc880-0000-7000-8000-00000000aaaa';

const listInvitations = vi.fn();
const createInvitation = vi.fn();
const revokeInvitation = vi.fn();
const resendInvites = vi.fn();
const listAwaitingSignIn = vi.fn();
const updateRole = vi.fn();
const removeMember = vi.fn();
const transferOwnership = vi.fn();

let activeRole: WorkspaceRole = WorkspaceRole.OWNER;

vi.mock('../api/invitations.api', () => ({
  invitationsApi: {
    list: (...args: unknown[]) => listInvitations(...args),
    create: (...args: unknown[]) => createInvitation(...args),
    revoke: (...args: unknown[]) => revokeInvitation(...args),
    awaitingSignIn: (...args: unknown[]) => listAwaitingSignIn(...args),
    resend: (...args: unknown[]) => resendInvites(...args),
    preview: vi.fn(),
    accept: vi.fn(),
  },
}));

vi.mock('../api/members.api', () => ({
  membersApi: {
    list: vi.fn(),
    updateRole: (...args: unknown[]) => updateRole(...args),
    remove: (...args: unknown[]) => removeMember(...args),
    transferOwnership: (...args: unknown[]) => transferOwnership(...args),
  },
}));

vi.mock('@/features/workspaces/hooks/use-workspaces', () => ({
  useActiveWorkspace: () => ({
    workspace: { id: WORKSPACE, name: 'Acme Product', role: activeRole },
    workspaces: [],
    isLoading: false,
    select: vi.fn(),
  }),
  useWorkspaceMembers: () => ({
    data: [
      {
        id: 'm1',
        workspaceId: WORKSPACE,
        role: WorkspaceRole.OWNER,
        joinedAt: '2026-01-01T00:00:00.000Z',
        user: { id: ME, name: 'Demo Owner', email: 'demo@coretask.dev', avatarUrl: null },
      },
      {
        id: 'm2',
        workspaceId: WORKSPACE,
        role: WorkspaceRole.MEMBER,
        joinedAt: '2026-02-01T00:00:00.000Z',
        user: { id: 'u2', name: 'Jonas Feld', email: 'jonas@coretask.dev', avatarUrl: null },
      },
    ],
    isLoading: false,
  }),
}));

function invitation(overrides: Record<string, unknown> = {}) {
  return {
    id: 'inv-1',
    workspaceId: WORKSPACE,
    email: 'ada@example.com',
    role: WorkspaceRole.MEMBER,
    invitedBy: { id: ME, name: 'Demo Owner', email: 'demo@coretask.dev', avatarUrl: null },
    expiresAt: '2099-01-01T00:00:00.000Z',
    expired: false,
    createdAt: '2026-08-01T00:00:00.000Z',
    ...overrides,
  };
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });

  return render(
    <QueryClientProvider client={client}>
      <MembersPage />
    </QueryClientProvider>,
  );
}

describe('MembersPage', () => {
  beforeEach(() => {
    listInvitations.mockReset();
    createInvitation.mockReset();
    revokeInvitation.mockReset();
    resendInvites.mockReset();
    listAwaitingSignIn.mockReset();
    updateRole.mockReset();
    removeMember.mockReset();
    transferOwnership.mockReset();
    activeRole = WorkspaceRole.OWNER;

    listInvitations.mockResolvedValue([]);
    listAwaitingSignIn.mockResolvedValue([]);
    resendInvites.mockResolvedValue({ sent: 1, skipped: 0 });
    useAuthStore.setState({
      status: 'authenticated',
      user: {
        id: ME,
        email: 'demo@coretask.dev',
        name: 'Demo Owner',
        avatarUrl: null,
        timezone: 'UTC',
        emailVerified: true,
        emailVerificationDueAt: null,
        hasPassword: true,
        twoFactorEnabled: false,
        createdAt: '2026-01-01T00:00:00.000Z',
        pronouns: null,
        jobTitle: null,
        department: null,
        aboutMe: null,
        outOfOffice: null,
      },
    });
  });

  it('lists members with their roles and marks you', async () => {
    renderPage();

    expect(await screen.findByText('Jonas Feld')).toBeInTheDocument();
    expect(screen.getByText('Demo Owner')).toBeInTheDocument();
    expect(screen.getByText('(you)')).toBeInTheDocument();
    expect(screen.getByText('Owner')).toBeInTheDocument();
  });

  it('shows pending invitations to an administrator', async () => {
    listInvitations.mockResolvedValue([invitation()]);
    renderPage();

    expect(await screen.findByText('ada@example.com')).toBeInTheDocument();
  });

  it('says so when nobody is waiting', async () => {
    renderPage();
    expect(await screen.findByText(/nobody is waiting/i)).toBeInTheDocument();
  });

  /**
   * Listing invitations is admin-only server-side, so asking as a member would
   * be a guaranteed 403. The page must not make the request at all.
   */
  it('hides invitations from a member and never asks for them', async () => {
    activeRole = WorkspaceRole.MEMBER;
    renderPage();

    expect(await screen.findByText('Jonas Feld')).toBeInTheDocument();
    expect(screen.queryByText(/pending invitations/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /invite/i })).not.toBeInTheDocument();
    expect(listInvitations).not.toHaveBeenCalled();
  });

  it('sends an invitation and closes the dialog', async () => {
    const user = setupUser();
    createInvitation.mockResolvedValue(invitation());
    renderPage();

    await user.click(await screen.findByRole('button', { name: /invite/i }));
    await user.type(screen.getByLabelText(/e-mail/i), 'ada@example.com');
    await user.click(screen.getByRole('button', { name: /send invitation/i }));

    await waitFor(() => expect(createInvitation).toHaveBeenCalledTimes(1));
    expect(createInvitation.mock.calls[0]?.[1]).toEqual({
      email: 'ada@example.com',
      role: WorkspaceRole.MEMBER,
    });
  });

  it('rejects a malformed address before sending anything', async () => {
    const user = setupUser();
    renderPage();

    await user.click(await screen.findByRole('button', { name: /invite/i }));
    await user.type(screen.getByLabelText(/e-mail/i), 'not-an-address');
    await user.click(screen.getByRole('button', { name: /send invitation/i }));

    expect(await screen.findByText(/valid e-mail/i)).toBeInTheDocument();
    expect(createInvitation).not.toHaveBeenCalled();
  });

  /** The picker must not offer what the API would refuse. */
  it('never offers Owner in the role picker', async () => {
    const user = setupUser();
    renderPage();

    await user.click(await screen.findByRole('button', { name: /invite/i }));
    // Scoped to the dialog: member rows carry their own "Role for …" pickers.
    await user.click(within(screen.getByRole('dialog')).getByLabelText(/role/i));

    expect(await screen.findByRole('option', { name: 'Admin' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Owner' })).not.toBeInTheDocument();
  });

  it('revokes an invitation', async () => {
    const user = setupUser();
    listInvitations.mockResolvedValue([invitation()]);
    revokeInvitation.mockResolvedValue(undefined);
    renderPage();

    await user.click(await screen.findByRole('button', { name: /revoke the invitation/i }));

    await waitFor(() => expect(revokeInvitation).toHaveBeenCalledWith(WORKSPACE, 'inv-1'));
  });

  describe('managing members', () => {
    it('offers a role picker for someone below you', async () => {
      renderPage();
      expect(await screen.findByLabelText(/role for jonas feld/i)).toBeInTheDocument();
    });

    /** Strictly-greater: the owner outranks everyone, so nobody outranks them. */
    it('shows the owner as a badge, not something editable', async () => {
      renderPage();

      await screen.findByText('Jonas Feld');
      expect(screen.queryByLabelText(/role for demo owner/i)).not.toBeInTheDocument();
      expect(screen.getByText('Owner')).toBeInTheDocument();
    });

    it('offers nothing at all to a plain member', async () => {
      activeRole = WorkspaceRole.MEMBER;
      renderPage();

      await screen.findByText('Jonas Feld');
      expect(screen.queryByLabelText(/role for/i)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /actions for jonas/i })).not.toBeInTheDocument();
    });

    it('changes a role through the picker', async () => {
      const user = setupUser();
      updateRole.mockResolvedValue({
        id: 'm2',
        workspaceId: WORKSPACE,
        role: WorkspaceRole.MANAGER,
        joinedAt: '2026-02-01T00:00:00.000Z',
        user: { id: 'u2', name: 'Jonas Feld', email: 'jonas@coretask.dev', avatarUrl: null },
      });

      renderPage();
      await user.click(await screen.findByLabelText(/role for jonas feld/i));
      await user.click(await screen.findByRole('option', { name: 'Manager' }));

      await waitFor(() => expect(updateRole).toHaveBeenCalledTimes(1));
      expect(updateRole.mock.calls[0]?.[2]).toEqual({ role: WorkspaceRole.MANAGER });
    });

    /** Removing someone is destructive and silent afterwards; it gets a prompt. */
    it('asks before removing, and says what else it will do', async () => {
      const user = setupUser();
      removeMember.mockResolvedValue({ removed: true, tasksUnassigned: 2, ticketsUnassigned: 0 });

      renderPage();
      await user.click(await screen.findByRole('button', { name: /actions for jonas feld/i }));
      await user.click(await screen.findByRole('menuitem', { name: /remove from workspace/i }));

      expect(await screen.findByText(/unassigned/i)).toBeInTheDocument();
      expect(removeMember).not.toHaveBeenCalled();

      await user.click(screen.getByRole('button', { name: /^remove$/i }));
      await waitFor(() => expect(removeMember).toHaveBeenCalledWith(WORKSPACE, 'm2'));
    });

    it('lets the prompt be dismissed without removing anyone', async () => {
      const user = setupUser();

      renderPage();
      await user.click(await screen.findByRole('button', { name: /actions for jonas feld/i }));
      await user.click(await screen.findByRole('menuitem', { name: /remove from workspace/i }));
      await user.click(screen.getByRole('button', { name: /cancel/i }));

      expect(removeMember).not.toHaveBeenCalled();
    });

    it('offers ownership transfer only to the owner', async () => {
      const user = setupUser();

      renderPage();
      await user.click(await screen.findByRole('button', { name: /actions for jonas feld/i }));
      expect(await screen.findByRole('menuitem', { name: /make owner/i })).toBeInTheDocument();
    });

    it('does not offer ownership transfer to an admin', async () => {
      const user = setupUser();
      activeRole = WorkspaceRole.ADMIN;

      renderPage();
      await user.click(await screen.findByRole('button', { name: /actions for jonas feld/i }));

      await screen.findByRole('menuitem', { name: /remove from workspace/i });
      expect(screen.queryByRole('menuitem', { name: /make owner/i })).not.toBeInTheDocument();
    });

    it('transfers ownership after confirming', async () => {
      const user = setupUser();
      transferOwnership.mockResolvedValue({
        id: 'm2',
        workspaceId: WORKSPACE,
        role: WorkspaceRole.OWNER,
        joinedAt: '2026-02-01T00:00:00.000Z',
        user: { id: 'u2', name: 'Jonas Feld', email: 'jonas@coretask.dev', avatarUrl: null },
      });

      renderPage();
      await user.click(await screen.findByRole('button', { name: /actions for jonas feld/i }));
      await user.click(await screen.findByRole('menuitem', { name: /make owner/i }));
      await user.click(screen.getByRole('button', { name: /transfer ownership/i }));

      await waitFor(() => expect(transferOwnership).toHaveBeenCalledWith(WORKSPACE, 'm2'));
    });

    /** The owner has no way out until they hand the workspace on. */
    it('never offers the owner a way to leave', async () => {
      renderPage();

      await screen.findByText('Jonas Feld');
      expect(
        screen.queryByRole('button', { name: /actions for demo owner/i }),
      ).not.toBeInTheDocument();
    });
  });

  /**
   * "Resend invite": a pending invitation's e-mail again, or — for someone the
   * Asana import made a member, who has never signed in — a set-up link. One at
   * a time from the row, or many at once by ticking them.
   */
  describe('resending invites', () => {
    it('marks a member who has never signed in and resends to them from the row', async () => {
      const user = setupUser();
      listAwaitingSignIn.mockResolvedValue([{ memberId: 'm2', lastSentAt: null }]);
      renderPage();

      expect(await screen.findByText(/has not signed in yet/i)).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: /resend the invite to jonas feld/i }));

      await waitFor(() =>
        expect(resendInvites).toHaveBeenCalledWith(WORKSPACE, { memberIds: ['m2'] }),
      );
    });

    it('offers nothing to resend to someone who has signed in', async () => {
      renderPage();

      await screen.findByText('Jonas Feld');
      await waitFor(() => expect(listAwaitingSignIn).toHaveBeenCalled());
      expect(
        screen.queryByRole('checkbox', { name: /select jonas feld/i }),
      ).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /resend the invite/i })).not.toBeInTheDocument();
    });

    it('sends to everyone ticked at once, members and invitations together', async () => {
      const user = setupUser();
      listAwaitingSignIn.mockResolvedValue([{ memberId: 'm2', lastSentAt: null }]);
      listInvitations.mockResolvedValue([invitation()]);
      resendInvites.mockResolvedValue({ sent: 2, skipped: 0 });
      renderPage();

      await user.click(await screen.findByRole('checkbox', { name: /select jonas feld/i }));
      await user.click(
        await screen.findByRole('checkbox', { name: /select the invitation to ada@example.com/i }),
      );

      const bar = screen.getByRole('toolbar', { name: /selected people/i });
      expect(within(bar).getByText('2 selected')).toBeInTheDocument();
      await user.click(within(bar).getByRole('button', { name: /resend 2 invites/i }));

      await waitFor(() =>
        expect(resendInvites).toHaveBeenCalledWith(WORKSPACE, {
          memberIds: ['m2'],
          invitationIds: ['inv-1'],
        }),
      );
      await waitFor(() =>
        expect(screen.queryByRole('toolbar', { name: /selected people/i })).not.toBeInTheDocument(),
      );
    });

    it('ticks everyone who has not signed in from the header', async () => {
      const user = setupUser();
      listAwaitingSignIn.mockResolvedValue([{ memberId: 'm2', lastSentAt: null }]);
      renderPage();

      await user.click(
        await screen.findByRole('checkbox', { name: /select everyone who has not signed in/i }),
      );

      expect(screen.getByRole('checkbox', { name: /select jonas feld/i })).toBeChecked();
      expect(screen.getByRole('toolbar', { name: /selected people/i })).toHaveTextContent(
        '1 selected',
      );
    });

    it('clears the selection without sending anything', async () => {
      const user = setupUser();
      listAwaitingSignIn.mockResolvedValue([{ memberId: 'm2', lastSentAt: null }]);
      renderPage();

      await user.click(await screen.findByRole('checkbox', { name: /select jonas feld/i }));
      await user.click(screen.getByRole('button', { name: /clear the selection/i }));

      expect(screen.queryByRole('toolbar', { name: /selected people/i })).not.toBeInTheDocument();
      expect(resendInvites).not.toHaveBeenCalled();
    });

    it('resends a pending invitation from its row', async () => {
      const user = setupUser();
      listInvitations.mockResolvedValue([invitation()]);
      renderPage();

      await user.click(
        await screen.findByRole('button', { name: /resend the invitation to ada@example.com/i }),
      );

      await waitFor(() =>
        expect(resendInvites).toHaveBeenCalledWith(WORKSPACE, { invitationIds: ['inv-1'] }),
      );
    });

    it('never asks a plain member who has not signed in', async () => {
      activeRole = WorkspaceRole.MEMBER;
      renderPage();

      await screen.findByText('Jonas Feld');
      expect(listAwaitingSignIn).not.toHaveBeenCalled();
      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    });
  });

  it('marks an expired invitation rather than hiding it', async () => {
    listInvitations.mockResolvedValue([
      invitation({ expired: true, expiresAt: '2020-01-01T00:00:00.000Z' }),
    ]);
    renderPage();

    expect(await screen.findByText(/expired/i)).toBeInTheDocument();
  });
});
