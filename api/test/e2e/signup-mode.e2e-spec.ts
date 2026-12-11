import { createHash } from 'node:crypto';

import { API_PREFIX, WorkspaceRole } from '@coretask/contracts';
import request from 'supertest';

import { AppConfigService } from '../../src/config/app-config.service';

import {
  closeTestContext,
  confirmEmail,
  createTestContext,
  uniqueEmail,
  VALID_PASSWORD,
  type TestContext,
} from './test-app';

/**
 * Who may register (`SIGNUP_MODE`). The suite's own setting is `open`; the
 * invite-only cases stand in for the setting on the running app, as the
 * webhook policy's cases do. A first sign-in with Google or Microsoft goes
 * through the same gate: see the single sign-on suite.
 */
describe('Sign-up mode (e2e)', () => {
  let context: TestContext;
  let config: AppConfigService;

  beforeAll(async () => {
    context = await createTestContext();
    config = context.app.get(AppConfigService);
  });

  beforeEach(async () => {
    await context.prisma.truncateAllTables();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await closeTestContext(context);
  });

  const server = () => context.app.getHttpServer();
  const url = (path: string) => `${API_PREFIX}${path}`;

  const inviteOnly = (allowedEmails: string[] = []) =>
    jest.spyOn(config, 'signup', 'get').mockReturnValue({ mode: 'invite', allowedEmails });

  const register = (email: string, name = 'Test User') =>
    request(server()).post(url('/auth/register')).send({ name, email, password: VALID_PASSWORD });

  const mode = async () =>
    (await request(server()).get(url('/auth/sso/providers')).expect(200)).body.data.signupMode;

  /** A workspace, made while sign-up is open, and an invitation from it with a known link. */
  const invite = async (email: string, token: string) => {
    const owner = await register(uniqueEmail('owner'), 'Olive Owner').expect(201);
    const ownerToken = owner.body.data.accessToken as string;
    await confirmEmail(context, owner.body.data.user.id as string);
    const workspace = await request(server())
      .post(url('/workspaces'))
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ name: 'Acme Product' })
      .expect(201);
    const workspaceId = workspace.body.data.id as string;
    const invitation = await request(server())
      .post(url(`/workspaces/${workspaceId}/invitations`))
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ email, role: WorkspaceRole.MEMBER })
      .expect(201);
    const invitationId = invitation.body.data.id as string;
    // The raw token exists only in the e-mail; a known hash gives a usable link.
    await context.prisma.workspaceInvitation.update({
      where: { id: invitationId },
      data: { tokenHash: createHash('sha256').update(token).digest('hex') },
    });
    return { workspaceId, invitationId, ownerToken };
  };

  describe('open', () => {
    it('registers anyone, and says so to the sign-in page', async () => {
      expect(await mode()).toBe('open');

      const email = uniqueEmail('anyone');
      const response = await register(email).expect(201);
      expect(response.body.data.user.email).toBe(email);
    });
  });

  describe('invite-only', () => {
    it('says so to the sign-in page', async () => {
      inviteOnly();
      expect(await mode()).toBe('invite');
    });

    it('refuses a stranger with 403 SIGNUP_CLOSED and makes no account', async () => {
      inviteOnly(['owner@coretask.test']);
      const email = uniqueEmail('stranger');

      const response = await register(email).expect(403);

      expect(response.body.success).toBe(false);
      expect(response.body.error.code).toBe('SIGNUP_CLOSED');
      expect(response.body.error.message).not.toContain(email);
      expect(await context.prisma.user.count()).toBe(0);
    });

    it('registers a listed address, whatever its case', async () => {
      const email = uniqueEmail('owner');
      inviteOnly([email]);

      const response = await register(email.toUpperCase()).expect(201);
      expect(response.body.data.user.email).toBe(email);
    });

    it('registers an invited address, which then accepts the invitation', async () => {
      const email = uniqueEmail('invited');
      const { workspaceId } = await invite(email, 'signup-mode-token');
      inviteOnly();

      // What the accept page shows someone with no account yet still works.
      const preview = await request(server())
        .get(url('/invitations/signup-mode-token'))
        .expect(200);
      expect(preview.body.data.email).toBe(email);

      const registered = await register(email, 'Ivy Invited').expect(201);
      const accepted = await request(server())
        .post(url('/invitations/signup-mode-token/accept'))
        .set('Authorization', `Bearer ${registered.body.data.accessToken as string}`)
        .expect(200);
      expect(accepted.body.data.workspaceId).toBe(workspaceId);
    });

    it('refuses an address whose invitation was revoked or has expired', async () => {
      const revoked = uniqueEmail('revoked');
      const first = await invite(revoked, 'revoked-token');
      await request(server())
        .delete(url(`/workspaces/${first.workspaceId}/invitations/${first.invitationId}`))
        .set('Authorization', `Bearer ${first.ownerToken}`)
        .expect(204);

      const expired = uniqueEmail('expired');
      const second = await invite(expired, 'expired-token');
      await context.prisma.workspaceInvitation.update({
        where: { id: second.invitationId },
        data: { expiresAt: new Date(Date.now() - 60_000) },
      });
      inviteOnly();

      for (const email of [revoked, expired]) {
        const response = await register(email).expect(403);
        expect(response.body.error.code).toBe('SIGNUP_CLOSED');
      }
    });

    it('answers the same for an address that already has an account as for any other', async () => {
      const email = uniqueEmail('member');
      await register(email).expect(201);
      inviteOnly();

      const response = await register(email).expect(403);
      expect(response.body.error.code).toBe('SIGNUP_CLOSED');
    });

    it('leaves people who already have an account signing in as before', async () => {
      const email = uniqueEmail('member');
      await register(email).expect(201);
      inviteOnly();

      await request(server())
        .post(url('/auth/login'))
        .send({ email, password: VALID_PASSWORD })
        .expect(200);
    });
  });
});
