import type { SignupMode } from '@coretask/contracts';

import { useSsoProviders } from './use-sso-providers';

/**
 * Whether this server lets anyone make an account or only invited people,
 * from the same public answer that says which sign-in buttons to show.
 * Until it arrives, and if it never does, sign-up is taken to be open: the
 * API has the last word either way, and refuses with SIGNUP_CLOSED.
 */
export function useSignupMode(): SignupMode {
  return useSsoProviders().data?.signupMode ?? 'open';
}
