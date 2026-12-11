import { AppException } from '../../src/common/exceptions/app.exception';
import type { AppConfigService } from '../../src/config/app-config.service';
import { EnvValidationError, parseEnv } from '../../src/config/env';
import type { PrismaService } from '../../src/database/prisma.service';
import { maySignUp, SignupPolicyService } from '../../src/modules/users/signup-policy.service';

/**
 * Who may make a new account. `open` is how CoreTask has always worked;
 * `invite` lets in an address a workspace has invited or the operator has
 * listed, and nobody else.
 */
describe('sign-up policy', () => {
  describe('the rule', () => {
    it('lets anyone in while sign-up is open', () => {
      expect(
        maySignUp('stranger@example.com', { mode: 'open', allowedEmails: [], invited: false }),
      ).toBe(true);
    });

    it('lets nobody in by default on an invite-only server', () => {
      expect(
        maySignUp('stranger@example.com', { mode: 'invite', allowedEmails: [], invited: false }),
      ).toBe(false);
    });

    it('lets in an invited address', () => {
      expect(
        maySignUp('ada@example.com', { mode: 'invite', allowedEmails: [], invited: true }),
      ).toBe(true);
    });

    it('lets in a listed address, whatever its case or padding', () => {
      const facts = {
        mode: 'invite',
        allowedEmails: ['owner@example.com'],
        invited: false,
      } as const;
      expect(maySignUp('  Owner@Example.COM ', facts)).toBe(true);
      expect(maySignUp('owner@example.org', facts)).toBe(false);
      // The whole address, not a piece of it.
      expect(maySignUp('not-owner@example.com', facts)).toBe(false);
    });
  });

  describe('the settings', () => {
    const base = {
      DATABASE_URL: 'postgresql://user:password@localhost:5432/coretask',
      JWT_ACCESS_SECRET: 'unit_test_access_secret_at_least_32_characters',
      JWT_REFRESH_SECRET: 'unit_test_refresh_secret_at_least_32_characters',
    };

    it('are open, with nobody listed, when unset or blank', () => {
      expect(parseEnv(base)).toMatchObject({ SIGNUP_MODE: 'open', SIGNUP_ALLOWED_EMAILS: [] });
      expect(parseEnv({ ...base, SIGNUP_MODE: '', SIGNUP_ALLOWED_EMAILS: ' ' })).toMatchObject({
        SIGNUP_MODE: 'open',
        SIGNUP_ALLOWED_EMAILS: [],
      });
    });

    it('read the mode whatever its case', () => {
      expect(parseEnv({ ...base, SIGNUP_MODE: ' Invite ' }).SIGNUP_MODE).toBe('invite');
    });

    it('refuse a mode that is neither', () => {
      expect(() => parseEnv({ ...base, SIGNUP_MODE: 'closed' })).toThrow(EnvValidationError);
    });

    it('trim and lower-case the list, dropping blanks and repeats', () => {
      const env = parseEnv({
        ...base,
        SIGNUP_ALLOWED_EMAILS: ' Owner@Example.com, ,ops@example.com,owner@example.com,',
      });
      expect(env.SIGNUP_ALLOWED_EMAILS).toEqual(['owner@example.com', 'ops@example.com']);
    });

    it('refuse a list entry that is not an address', () => {
      expect(() => parseEnv({ ...base, SIGNUP_ALLOWED_EMAILS: 'owner@example.com;ops' })).toThrow(
        EnvValidationError,
      );
    });
  });

  describe('the gate', () => {
    const findFirst = jest.fn();
    const gate = (mode: 'open' | 'invite', allowedEmails: string[] = []) =>
      new SignupPolicyService(
        { workspaceInvitation: { findFirst } } as unknown as PrismaService,
        { signup: { mode, allowedEmails } } as unknown as AppConfigService,
      );

    beforeEach(() => {
      findFirst.mockReset();
      findFirst.mockResolvedValue(null);
    });

    it('asks nothing of the database while sign-up is open', async () => {
      await expect(gate('open').assertMaySignUp('stranger@example.com')).resolves.toBeUndefined();
      expect(findFirst).not.toHaveBeenCalled();
    });

    it('refuses a stranger with 403 SIGNUP_CLOSED', async () => {
      const refusal = await gate('invite')
        .assertMaySignUp('stranger@example.com')
        .catch((error: unknown) => error);

      expect(refusal).toBeInstanceOf(AppException);
      expect((refusal as AppException).code).toBe('SIGNUP_CLOSED');
      expect((refusal as AppException).getStatus()).toBe(403);
      // Nothing about this address in particular.
      expect((refusal as AppException).message).not.toContain('stranger@example.com');
      expect((refusal as AppException).details).toBeNull();
    });

    it('lets a listed address through without looking for an invitation', async () => {
      await expect(
        gate('invite', ['owner@example.com']).assertMaySignUp('OWNER@example.com'),
      ).resolves.toBeUndefined();
      expect(findFirst).not.toHaveBeenCalled();
    });

    it('lets an invited address through, matched lower-cased', async () => {
      findFirst.mockResolvedValue({ id: 'invitation' });
      await expect(gate('invite').assertMaySignUp(' Ada@Example.com ')).resolves.toBeUndefined();
    });

    it('counts only an invitation still waiting: not used, revoked or expired', async () => {
      const before = Date.now();
      await gate('invite')
        .assertMaySignUp('Ada@Example.com')
        .catch(() => undefined);

      const [query] = findFirst.mock.calls[0] as [
        { where: { email: string; acceptedAt: null; revokedAt: null; expiresAt: { gt: Date } } },
      ];
      expect(query.where).toMatchObject({
        email: 'ada@example.com',
        acceptedAt: null,
        revokedAt: null,
      });
      expect(query.where.expiresAt.gt.getTime()).toBeGreaterThanOrEqual(before);
    });
  });
});
