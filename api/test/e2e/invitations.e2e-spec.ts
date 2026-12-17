import { createHash } from 'node:crypto';

import { API_PREFIX, INVITATION_EXPIRY_DAYS, WorkspaceRole } from '@coretask/contracts';
import request from 'supertest';

import { EmailQueue } from '../../src/jobs/email/email.queue';
import type { AccountSetupEmailJobData, InvitationEmailJobData } from '../../src/jobs/queue-names';

import {
  closeTestContext,
  confirmEmail,
  createTestContext,
  uniqueEmail,
  VALID_PASSWORD,
  type TestContext,
} from './test-app';

describe('Invitations (e2e)', () => {
  let context: TestContext;

  beforeAll(async () => {
    context = await createTestContext();
  });

  beforeEach(async () => {
    await context.prisma.truncateAllTables();
  });

  afterAll(async () => {
    await closeTestContext(context);
  });

  const server = () => context.app.getHttpServer();
  const url = (path: string) => `${API_PREFIX}${path}`;

  interface Actor {
    token: string;
    userId: string;
    email: string;
  }

  interface Scope {
    owner: Actor;
    workspaceId: string;
  }

  const registerUser = async (name = 'Test User', email = uniqueEmail()): Promise<Actor> => {
    const response = await request(server())
      .post(url('/auth/register'))
      .send({ name, email, password: VALID_PASSWORD })
      .expect(201);
    await confirmEmail(context, response.body.data.user.id as string);

    return {
      token: response.body.data.accessToken as string,
      userId: response.body.data.user.id as string,
      email,
    };
  };

  const setupScope = async (): Promise<Scope> => {
    const owner = await registerUser();

    const workspace = await request(server())
      .post(url('/workspaces'))
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ name: 'Acme Product' })
      .expect(201);

    return { owner, workspaceId: workspace.body.data.id as string };
  };

  const addMember = async (scope: Scope, actor: Actor, role: WorkspaceRole) => {
    await context.prisma.workspaceMember.create({
      data: { workspaceId: scope.workspaceId, userId: actor.userId, role },
    });
  };

  const invitationsUrl = (scope: Scope) => url(`/workspaces/${scope.workspaceId}/invitations`);

  const invite = async (
    scope: Scope,
    email: string,
    role: WorkspaceRole = WorkspaceRole.MEMBER,
    actor?: Actor,
  ) => {
    const response = await request(server())
      .post(invitationsUrl(scope))
      .set('Authorization', `Bearer ${(actor ?? scope.owner).token}`)
      .send({ email, role })
      .expect(201);

    return response.body.data;
  };

  /**
   * The raw token exists only in the e-mail, which the test cannot read. Setting
   * a known hash directly is the least invasive way to obtain a usable link —
   * and it exercises the same lookup the real token takes.
   */
  const setToken = async (invitationId: string, token: string) => {
    await context.prisma.workspaceInvitation.update({
      where: { id: invitationId },
      data: { tokenHash: createHash('sha256').update(token).digest('hex') },
    });
    return token;
  };

  describe('inviting', () => {
    it('creates a pending invitation and normalises the address', async () => {
      const scope = await setupScope();
      const invitation = await invite(scope, 'Ada@Example.COM');

      expect(invitation).toMatchObject({
        email: 'ada@example.com',
        role: WorkspaceRole.MEMBER,
        expired: false,
      });
      expect(invitation.invitedBy.id).toBe(scope.owner.userId);
    });

    /** The token is the credential; listing it would let any admin impersonate. */
    it('never returns the token', async () => {
      const scope = await setupScope();
      const invitation = await invite(scope, 'ada@example.com');

      expect(invitation).not.toHaveProperty('token');
      expect(invitation).not.toHaveProperty('tokenHash');

      const list = await request(server())
        .get(invitationsUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

      expect(JSON.stringify(list.body)).not.toContain('tokenHash');
    });

    it('expires a week out', async () => {
      const scope = await setupScope();
      const invitation = await invite(scope, 'ada@example.com');

      const days = (new Date(invitation.expiresAt).getTime() - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(INVITATION_EXPIRY_DAYS - 1);
      expect(days).toBeLessThanOrEqual(INVITATION_EXPIRY_DAYS);
    });

    /**
     * Re-inviting is also "resend" and "change their role before they accept",
     * so it refreshes one row instead of stacking offers — which is what stops a
     * revoked link surviving alongside a fresh one.
     */
    it('refreshes the existing invitation rather than creating a second', async () => {
      const scope = await setupScope();
      const first = await invite(scope, 'ada@example.com', WorkspaceRole.GUEST);
      const second = await invite(scope, 'ada@example.com', WorkspaceRole.MANAGER);

      expect(second.id).toBe(first.id);
      expect(second.role).toBe(WorkspaceRole.MANAGER);

      const list = await request(server())
        .get(invitationsUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

      expect(list.body.data).toHaveLength(1);
    });

    it('invalidates the previous link when an invitation is refreshed', async () => {
      const scope = await setupScope();
      const invitation = await invite(scope, 'ada@example.com');
      const stale = await setToken(invitation.id, 'stale-token-value');

      await invite(scope, 'ada@example.com');

      await request(server())
        .get(url(`/invitations/${stale}`))
        .expect(404);
    });

    it('rejects an address that is already a member', async () => {
      const scope = await setupScope();

      await request(server())
        .post(invitationsUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ email: scope.owner.email, role: WorkspaceRole.MEMBER })
        .expect(409);
    });

    it('rejects a malformed address', async () => {
      const scope = await setupScope();

      await request(server())
        .post(invitationsUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ email: 'not-an-address', role: WorkspaceRole.MEMBER })
        .expect(422);
    });
  });

  describe('who may invite, and at what role', () => {
    it('refuses a member', async () => {
      const scope = await setupScope();
      const member = await registerUser('Member');
      await addMember(scope, member, WorkspaceRole.MEMBER);

      await request(server())
        .post(invitationsUrl(scope))
        .set('Authorization', `Bearer ${member.token}`)
        .send({ email: 'ada@example.com', role: WorkspaceRole.MEMBER })
        .expect(403);
    });

    it('refuses a manager, who is below ADMIN', async () => {
      const scope = await setupScope();
      const manager = await registerUser('Manager');
      await addMember(scope, manager, WorkspaceRole.MANAGER);

      await request(server())
        .post(invitationsUrl(scope))
        .set('Authorization', `Bearer ${manager.token}`)
        .send({ email: 'ada@example.com', role: WorkspaceRole.GUEST })
        .expect(403);
    });

    /** Otherwise privilege escalation is one invitation away. */
    it('refuses an admin trying to grant a role above their own', async () => {
      const scope = await setupScope();
      const admin = await registerUser('Admin');
      await addMember(scope, admin, WorkspaceRole.ADMIN);

      await request(server())
        .post(invitationsUrl(scope))
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ email: 'ada@example.com', role: WorkspaceRole.OWNER })
        .expect(403);
    });

    it('refuses OWNER even from the owner, because that is a transfer', async () => {
      const scope = await setupScope();

      await request(server())
        .post(invitationsUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ email: 'ada@example.com', role: WorkspaceRole.OWNER })
        .expect(403);
    });

    it('lets an admin grant their own role and below', async () => {
      const scope = await setupScope();
      const admin = await registerUser('Admin');
      await addMember(scope, admin, WorkspaceRole.ADMIN);

      await invite(scope, 'peer@example.com', WorkspaceRole.ADMIN, admin);
      await invite(scope, 'junior@example.com', WorkspaceRole.GUEST, admin);
    });

    it('refuses a non-member entirely', async () => {
      const scope = await setupScope();
      const stranger = await registerUser('Stranger');

      await request(server())
        .get(invitationsUrl(scope))
        .set('Authorization', `Bearer ${stranger.token}`)
        .expect(403);
    });
  });

  describe('preview', () => {
    it('is readable without a session, and names the workspace', async () => {
      const scope = await setupScope();
      const invitation = await invite(scope, 'ada@example.com');
      const token = await setToken(invitation.id, 'preview-token');

      const response = await request(server())
        .get(url(`/invitations/${token}`))
        .expect(200);

      expect(response.body.data).toMatchObject({
        workspaceName: 'Acme Product',
        email: 'ada@example.com',
        role: WorkspaceRole.MEMBER,
      });
    });

    /** Whoever holds a link is not a member; they get context, nothing more. */
    it('exposes nothing about the workspace beyond its name', async () => {
      const scope = await setupScope();
      const invitation = await invite(scope, 'ada@example.com');
      const token = await setToken(invitation.id, 'thin-preview-token');

      const response = await request(server())
        .get(url(`/invitations/${token}`))
        .expect(200);

      /*
       * An exhaustive list, so widening the preview has to be a deliberate edit
       * here rather than something that slips out with a new field on the model.
       * `teamName` and `projectName` are the only additions since: names, on
       * the same footing as the role — material to deciding whether to
       * accept, and saying nothing about the workspace's people.
       */
      expect(Object.keys(response.body.data).sort()).toEqual([
        'email',
        'expiresAt',
        'invitedByName',
        'projectName',
        'role',
        'teamName',
        'workspaceName',
      ]);
    });

    it('reports no team when the invitation named none', async () => {
      const scope = await setupScope();
      const invitation = await invite(scope, 'ada@example.com');
      const token = await setToken(invitation.id, 'no-team-token');

      const response = await request(server())
        .get(url(`/invitations/${token}`))
        .expect(200);

      expect(response.body.data.teamName).toBeNull();
    });

    it('404s an unknown token', async () => {
      await request(server()).get(url('/invitations/nothing-like-a-real-token')).expect(404);
    });
  });

  describe('accepting', () => {
    it('joins the workspace at the invited role', async () => {
      const scope = await setupScope();
      const email = uniqueEmail();
      const invitation = await invite(scope, email, WorkspaceRole.MANAGER);
      const token = await setToken(invitation.id, 'accept-token');

      const invitee = await registerUser('Invitee', email);

      const response = await request(server())
        .post(url(`/invitations/${token}/accept`))
        .set('Authorization', `Bearer ${invitee.token}`)
        .expect(200);

      expect(response.body.data).toMatchObject({
        workspaceId: scope.workspaceId,
        role: WorkspaceRole.MANAGER,
      });

      const membership = await context.prisma.workspaceMember.findUnique({
        where: { workspaceId_userId: { workspaceId: scope.workspaceId, userId: invitee.userId } },
      });
      expect(membership?.role).toBe(WorkspaceRole.MANAGER);
      expect(membership?.invitedById).toBe(scope.owner.userId);
    });

    it('confirms the address, since the link was mailed to it', async () => {
      const scope = await setupScope();
      const email = uniqueEmail();
      const invitation = await invite(scope, email, WorkspaceRole.MEMBER);
      const token = await setToken(invitation.id, 'verify-token');
      const invitee = await registerUser('Invitee', email);

      await request(server())
        .post(url(`/invitations/${token}/accept`))
        .set('Authorization', `Bearer ${invitee.token}`)
        .expect(200);

      const me = await request(server())
        .get(url('/auth/me'))
        .set('Authorization', `Bearer ${invitee.token}`)
        .expect(200);
      expect(me.body.data.emailVerified).toBe(true);
    });

    /**
     * Without this, forwarding the e-mail hands the workspace to whoever opens
     * it, and the invitation stops being a statement about *who* was invited.
     */
    it('refuses an account whose address does not match', async () => {
      const scope = await setupScope();
      const invitation = await invite(scope, 'intended@example.com');
      const token = await setToken(invitation.id, 'mismatch-token');

      const someoneElse = await registerUser('Someone Else');

      await request(server())
        .post(url(`/invitations/${token}/accept`))
        .set('Authorization', `Bearer ${someoneElse.token}`)
        .expect(403);

      const members = await context.prisma.workspaceMember.count({
        where: { workspaceId: scope.workspaceId },
      });
      expect(members).toBe(1);
    });

    it('matches the address case-insensitively', async () => {
      const scope = await setupScope();
      const email = `Mixed.Case.${Date.now()}@Example.com`;
      const invitation = await invite(scope, email);
      const token = await setToken(invitation.id, 'case-token');

      const invitee = await registerUser('Invitee', email.toLowerCase());

      await request(server())
        .post(url(`/invitations/${token}/accept`))
        .set('Authorization', `Bearer ${invitee.token}`)
        .expect(200);
    });

    it('requires a session', async () => {
      const scope = await setupScope();
      const invitation = await invite(scope, 'ada@example.com');
      const token = await setToken(invitation.id, 'anonymous-token');

      await request(server())
        .post(url(`/invitations/${token}/accept`))
        .expect(401);
    });

    it('cannot be used twice', async () => {
      const scope = await setupScope();
      const email = uniqueEmail();
      const invitation = await invite(scope, email);
      const token = await setToken(invitation.id, 'single-use-token');
      const invitee = await registerUser('Invitee', email);

      await request(server())
        .post(url(`/invitations/${token}/accept`))
        .set('Authorization', `Bearer ${invitee.token}`)
        .expect(200);

      await request(server())
        .post(url(`/invitations/${token}/accept`))
        .set('Authorization', `Bearer ${invitee.token}`)
        .expect(404);
    });

    it('refuses an expired invitation', async () => {
      const scope = await setupScope();
      const email = uniqueEmail();
      const invitation = await invite(scope, email);
      const token = await setToken(invitation.id, 'expired-token');
      const invitee = await registerUser('Invitee', email);

      await context.prisma.workspaceInvitation.update({
        where: { id: invitation.id },
        data: { expiresAt: new Date(Date.now() - 1_000) },
      });

      await request(server())
        .post(url(`/invitations/${token}/accept`))
        .set('Authorization', `Bearer ${invitee.token}`)
        .expect(404);
    });

    it('drops out of the pending list once accepted', async () => {
      const scope = await setupScope();
      const email = uniqueEmail();
      const invitation = await invite(scope, email);
      const token = await setToken(invitation.id, 'accepted-token');
      const invitee = await registerUser('Invitee', email);

      await request(server())
        .post(url(`/invitations/${token}/accept`))
        .set('Authorization', `Bearer ${invitee.token}`)
        .expect(200);

      const list = await request(server())
        .get(invitationsUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

      expect(list.body.data).toHaveLength(0);
    });

    it('notifies whoever sent the invitation', async () => {
      const scope = await setupScope();
      const email = uniqueEmail();
      const invitation = await invite(scope, email);
      const token = await setToken(invitation.id, 'notify-token');
      const invitee = await registerUser('Invitee', email);

      await request(server())
        .post(url(`/invitations/${token}/accept`))
        .set('Authorization', `Bearer ${invitee.token}`)
        .expect(200);

      const inbox = await request(server())
        .get(url(`/workspaces/${scope.workspaceId}/notifications`))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

      const accepted = inbox.body.data.items.filter((item: { title: string }) =>
        item.title.includes('accepted'),
      );
      expect(accepted).toHaveLength(1);
    });
  });

  describe('revoking', () => {
    it('stops the link working', async () => {
      const scope = await setupScope();
      const invitation = await invite(scope, 'ada@example.com');
      const token = await setToken(invitation.id, 'revoked-token');

      await request(server())
        .delete(`${invitationsUrl(scope)}/${invitation.id}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(204);

      await request(server())
        .get(url(`/invitations/${token}`))
        .expect(404);
    });

    it('drops it from the pending list', async () => {
      const scope = await setupScope();
      const invitation = await invite(scope, 'ada@example.com');

      await request(server())
        .delete(`${invitationsUrl(scope)}/${invitation.id}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(204);

      const list = await request(server())
        .get(invitationsUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

      expect(list.body.data).toHaveLength(0);
    });

    it('cannot be revoked twice', async () => {
      const scope = await setupScope();
      const invitation = await invite(scope, 'ada@example.com');
      const revokeUrl = `${invitationsUrl(scope)}/${invitation.id}`;

      await request(server())
        .delete(revokeUrl)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(204);

      await request(server())
        .delete(revokeUrl)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(404);
    });

    it('will not reach into another workspace', async () => {
      const first = await setupScope();
      const second = await setupScope();
      const invitation = await invite(first, 'ada@example.com');

      await request(server())
        .delete(url(`/workspaces/${second.workspaceId}/invitations/${invitation.id}`))
        .set('Authorization', `Bearer ${second.owner.token}`)
        .expect(404);
    });

    /** A revoked address can be invited again — that is the same refresh path. */
    it('allows re-inviting after a revoke', async () => {
      const scope = await setupScope();
      const invitation = await invite(scope, 'ada@example.com');

      await request(server())
        .delete(`${invitationsUrl(scope)}/${invitation.id}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(204);

      const reissued = await invite(scope, 'ada@example.com');
      const token = await setToken(reissued.id, 'reissued-token');

      await request(server())
        .get(url(`/invitations/${token}`))
        .expect(200);
    });
  });

  /**
   * "Resend invite": a pending invitation's e-mail again, or — for someone the
   * Asana import made a member, who has never signed in — a link to choose a
   * password. The queue is watched, as the password reset tests do, since that
   * is the last place the raw token is seen.
   */
  describe('resending', () => {
    let setUpLinks: AccountSetupEmailJobData[];
    let invitationEmails: InvitationEmailJobData[];

    beforeEach(() => {
      setUpLinks = [];
      invitationEmails = [];
      const queue = context.app.get(EmailQueue);
      jest.spyOn(queue, 'enqueueAccountSetup').mockImplementation(async (data) => {
        setUpLinks.push(data);
      });
      jest.spyOn(queue, 'enqueueInvitation').mockImplementation(async (data) => {
        invitationEmails.push(data);
      });
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    /** What the Asana import leaves: an account with no password, made a member. */
    const addNeverSignedIn = async (scope: Scope, name = 'Nora Jackson') => {
      const user = await context.prisma.user.create({
        data: { email: uniqueEmail('imported'), name, passwordHash: null },
      });
      const member = await context.prisma.workspaceMember.create({
        data: { workspaceId: scope.workspaceId, userId: user.id, role: WorkspaceRole.MEMBER },
      });
      return { memberId: member.id, userId: user.id, email: user.email };
    };

    const resend = (
      scope: Scope,
      body: { memberIds?: string[]; invitationIds?: string[] },
      actor?: Actor,
    ) =>
      request(server())
        .post(`${invitationsUrl(scope)}/resend`)
        .set('Authorization', `Bearer ${(actor ?? scope.owner).token}`)
        .send(body);

    const awaiting = async (scope: Scope) => {
      const response = await request(server())
        .get(`${invitationsUrl(scope)}/awaiting-sign-in`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);
      return response.body.data as Array<{ memberId: string; lastSentAt: string | null }>;
    };

    /** Past the one-minute guard against sending twice. */
    const age = async (invitationId: string) => {
      await context.prisma.workspaceInvitation.update({
        where: { id: invitationId },
        data: { updatedAt: new Date(Date.now() - 5 * 60_000) },
      });
    };

    it('lists only the members who have never signed in', async () => {
      const scope = await setupScope();
      const imported = await addNeverSignedIn(scope);
      await addMember(scope, await registerUser('Signed Up'), WorkspaceRole.MEMBER);

      expect(await awaiting(scope)).toEqual([{ memberId: imported.memberId, lastSentAt: null }]);
    });

    it('sends a member a set-up link that sets their password and lets them in', async () => {
      const scope = await setupScope();
      const imported = await addNeverSignedIn(scope);

      const response = await resend(scope, { memberIds: [imported.memberId] }).expect(200);
      expect(response.body.data).toEqual({ sent: 1, skipped: 0 });
      expect(setUpLinks).toEqual([
        expect.objectContaining({
          email: imported.email,
          name: 'Nora Jackson',
          workspaceName: 'Acme Product',
          invitedByName: 'Test User',
          token: expect.any(String),
        }),
      ]);
      // It lasts as long as an invitation, not an hour like a reset.
      const expires = new Date(setUpLinks[0]!.expiresAt).getTime();
      expect(expires).toBeGreaterThan(Date.now() + (INVITATION_EXPIRY_DAYS - 1) * 86_400_000);
      expect((await awaiting(scope))[0]?.lastSentAt).toEqual(expect.any(String));

      await request(server())
        .post(url('/auth/reset-password'))
        .send({ token: setUpLinks[0]!.token, password: VALID_PASSWORD })
        .expect(204);
      await request(server())
        .post(url('/auth/login'))
        .send({ email: imported.email, password: VALID_PASSWORD })
        .expect(200);
      expect(await awaiting(scope)).toEqual([]);
    });

    it('skips a member who has signed in, and one sent a link a moment ago', async () => {
      const scope = await setupScope();
      const imported = await addNeverSignedIn(scope);
      const signedUp = await registerUser('Signed Up');
      await addMember(scope, signedUp, WorkspaceRole.MEMBER);
      const signedUpMember = await context.prisma.workspaceMember.findFirstOrThrow({
        where: { workspaceId: scope.workspaceId, userId: signedUp.userId },
      });

      const first = await resend(scope, {
        memberIds: [imported.memberId, signedUpMember.id],
      }).expect(200);
      expect(first.body.data).toEqual({ sent: 1, skipped: 1 });

      const again = await resend(scope, { memberIds: [imported.memberId] }).expect(200);
      expect(again.body.data).toEqual({ sent: 0, skipped: 1 });
      expect(setUpLinks).toHaveLength(1);
    });

    it('sends a pending invitation again with a new link, and the old one stops working', async () => {
      const scope = await setupScope();
      const invitation = await invite(scope, 'ada@example.com', WorkspaceRole.ADMIN);
      const oldToken = await setToken(invitation.id, 'old-token');
      await age(invitation.id);
      // The first e-mail, from inviting, is not the one under test.
      invitationEmails = [];

      const response = await resend(scope, { invitationIds: [invitation.id] }).expect(200);
      expect(response.body.data).toEqual({ sent: 1, skipped: 0 });
      expect(invitationEmails).toEqual([
        expect.objectContaining({ email: 'ada@example.com', role: WorkspaceRole.ADMIN }),
      ]);

      await request(server())
        .get(url(`/invitations/${oldToken}`))
        .expect(404);
      await request(server())
        .get(url(`/invitations/${invitationEmails[0]!.token}`))
        .expect(200);
    });

    it('skips an invitation sent under a minute ago', async () => {
      const scope = await setupScope();
      const invitation = await invite(scope, 'ada@example.com');

      const response = await resend(scope, { invitationIds: [invitation.id] }).expect(200);
      expect(response.body.data).toEqual({ sent: 0, skipped: 1 });
    });

    it('does both at once', async () => {
      const scope = await setupScope();
      const imported = await addNeverSignedIn(scope);
      const invitation = await invite(scope, 'ada@example.com');
      await age(invitation.id);

      const response = await resend(scope, {
        memberIds: [imported.memberId],
        invitationIds: [invitation.id],
      }).expect(200);
      expect(response.body.data).toEqual({ sent: 2, skipped: 0 });
    });

    it('skips an invitation at a role above the sender’s own', async () => {
      const scope = await setupScope();
      const admin = await registerUser('An Admin');
      await addMember(scope, admin, WorkspaceRole.ADMIN);
      const invitation = await invite(scope, 'ada@example.com', WorkspaceRole.SUPER_ADMIN);
      await age(invitation.id);

      const response = await resend(scope, { invitationIds: [invitation.id] }, admin).expect(200);
      expect(response.body.data).toEqual({ sent: 0, skipped: 1 });
    });

    it('will not reach into another workspace', async () => {
      const scope = await setupScope();
      const other = await setupScope();
      const imported = await addNeverSignedIn(other);

      const response = await resend(scope, { memberIds: [imported.memberId] }).expect(200);
      expect(response.body.data).toEqual({ sent: 0, skipped: 1 });
      expect(setUpLinks).toEqual([]);
    });

    it('refuses a member', async () => {
      const scope = await setupScope();
      const member = await registerUser('Plain Member');
      await addMember(scope, member, WorkspaceRole.MEMBER);
      const imported = await addNeverSignedIn(scope);

      await resend(scope, { memberIds: [imported.memberId] }, member).expect(403);
      await request(server())
        .get(`${invitationsUrl(scope)}/awaiting-sign-in`)
        .set('Authorization', `Bearer ${member.token}`)
        .expect(403);
    });

    it('refuses a request that names nobody', async () => {
      const scope = await setupScope();
      await resend(scope, {}).expect(400);
    });
  });
});
