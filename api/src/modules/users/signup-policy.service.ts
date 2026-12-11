import type { SignupMode } from '@coretask/contracts';
import { Injectable, Logger } from '@nestjs/common';

import { AppException } from '../../common/exceptions/app.exception';
import { AppConfigService } from '../../config/app-config.service';
import { PrismaService } from '../../database/prisma.service';

import { UsersService } from './users.service';

/** What the rule needs to know about one address; see {@link maySignUp}. */
export interface SignupFacts {
  mode: SignupMode;
  /** `SIGNUP_ALLOWED_EMAILS`, lower-cased. */
  allowedEmails: readonly string[];
  /** A workspace invitation to the address is waiting: not used, revoked or expired. */
  invited: boolean;
}

/**
 * Whether a new account may be made for an address. In `open` mode, always.
 * In `invite` mode, only for an address the operator listed or a workspace
 * has invited. Kept apart from the database so the rule reads, and tests, as
 * what it is.
 */
export function maySignUp(email: string, facts: SignupFacts): boolean {
  if (facts.mode === 'open') return true;
  return facts.invited || facts.allowedEmails.includes(UsersService.normalizeEmail(email));
}

/**
 * The gate in front of every way a person makes their own account: the
 * register form, and a first sign-in with Google or Microsoft. It is asked
 * only when an account is about to be created, so people who already have
 * one never meet it.
 *
 * Not asked for accounts a workspace makes for its own people — a first
 * sign-in through its SAML provider on a domain it has proved, an import, an
 * API key's service account: those are the workspace's decision, as an
 * invitation is.
 */
@Injectable()
export class SignupPolicyService {
  private readonly logger = new Logger(SignupPolicyService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
  ) {}

  get mode(): SignupMode {
    return this.config.signup.mode;
  }

  /**
   * Throws SIGNUP_CLOSED (403) unless an account may be made for the address.
   * One answer for every refusal: it says the server is invite-only, never
   * why this address in particular fell short.
   */
  async assertMaySignUp(email: string): Promise<void> {
    const { mode, allowedEmails } = this.config.signup;
    if (mode === 'open') return;

    const address = UsersService.normalizeEmail(email);
    const listed = maySignUp(address, { mode, allowedEmails, invited: false });
    if (listed || (await this.hasLiveInvitation(address))) return;

    this.logger.log('Sign-up refused: the server is invite-only');
    throw AppException.forbidden('SIGNUP_CLOSED');
  }

  /** Invitations store the address lower-cased, so an exact match is a case-insensitive one. */
  private async hasLiveInvitation(email: string): Promise<boolean> {
    const invitation = await this.prisma.workspaceInvitation.findFirst({
      where: { email, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { id: true },
    });
    return invitation !== null;
  }
}
