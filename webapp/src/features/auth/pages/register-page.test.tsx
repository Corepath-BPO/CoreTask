import { ERROR_CODE_MESSAGES } from '@coretask/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api/api-error';
import { renderWithRouter, screen, setupUser, waitFor, within } from '@/test/test-utils';

import type * as SsoApiModule from '../api/sso.api';

import { RegisterPage } from './register-page';

// The network is mocked so these stay unit tests: they assert the form's
// validation and submission contract, not the API's behaviour.
const registerUser = vi.fn();
const providers = vi.fn();
// What the last attempt to register failed with, as the mutation reports it.
let registerError: unknown = null;

vi.mock('../api/sso.api', async (importOriginal) => {
  const actual = await importOriginal<typeof SsoApiModule>();
  return { ssoApi: { ...actual.ssoApi, providers: () => providers() } };
});

vi.mock('../hooks/use-auth', () => ({
  useAuth: () => ({
    register: { mutateAsync: registerUser, isPending: false, error: registerError },
    login: { mutateAsync: vi.fn(), isPending: false, error: null },
    logout: { mutate: vi.fn(), isPending: false },
    signOut: vi.fn(),
  }),
}));

const VALID = {
  name: 'Ada Lovelace',
  email: 'ada@example-company.com',
  password: 'CoreTask!2024',
};

async function fillAndSubmit(overrides: Partial<typeof VALID> = {}) {
  const values = { ...VALID, ...overrides };
  const user = setupUser();

  await user.type(screen.getByLabelText(/full name/i), values.name);
  const email = screen.getByLabelText(/work email/i);
  if ((email as HTMLInputElement).value === '') await user.type(email, values.email);
  await user.type(screen.getByLabelText(/^password/i), values.password);
  await user.type(screen.getByLabelText(/confirm password/i), values.password);
  await user.click(screen.getByLabelText(/i agree/i));
  await user.click(screen.getByRole('button', { name: /create account/i }));
}

describe('RegisterPage', () => {
  beforeEach(() => {
    registerUser.mockReset();
    registerUser.mockResolvedValue(undefined);
    registerError = null;
    providers.mockResolvedValue({
      google: false,
      microsoft: false,
      saml: true,
      signupMode: 'open',
    });
  });

  it('submits a valid form', async () => {
    await renderWithRouter(RegisterPage, { initialPath: '/register' });
    await fillAndSubmit();

    await waitFor(() =>
      expect(registerUser).toHaveBeenCalledWith({
        name: VALID.name,
        email: VALID.email,
        password: VALID.password,
      }),
    );
  });

  /*
   * The invitation flow depends on both of these. Someone with no account
   * lands on /invitations/<token>, clicks "Create an account", and arrives here
   * with ?redirect=/invitations/<token>&email=<invited address>.
   *
   * Ignoring either one strands them: without the redirect they finish signup
   * on the dashboard with the invitation silently abandoned, and without the
   * prefill they can register the wrong address and hit "this invitation was
   * sent to someone else" with no way back.
   */
  describe('arriving from an invitation', () => {
    const TOKEN_PATH = '/invitations/abc123';

    /*
     * Asserted on what renders rather than on `window.location`: the test router
     * uses an in-memory history, so the browser URL never changes and a pathname
     * assertion would pass or fail for reasons unrelated to the navigation. The
     * harness's /invitations/$token stub renders this text.
     */
    it('returns to the invitation after signing up, not the dashboard', async () => {
      await renderWithRouter(RegisterPage, {
        initialPath: `/register?redirect=${encodeURIComponent(TOKEN_PATH)}`,
      });

      await fillAndSubmit();

      await waitFor(() => expect(registerUser).toHaveBeenCalled());
      expect(await screen.findByText('accept invitation')).toBeInTheDocument();
    });

    it('prefills the invited address so the account matches the invitation', async () => {
      await renderWithRouter(RegisterPage, {
        initialPath: `/register?redirect=${encodeURIComponent(TOKEN_PATH)}&email=${encodeURIComponent('invited@example-company.com')}`,
      });

      const email = screen.getByLabelText(/work email/i) as HTMLInputElement;
      expect(email.value).toBe('invited@example-company.com');
      // Editable rather than locked: someone may genuinely want a different
      // address, and the API rejects a mismatch anyway.
      expect(email).not.toHaveAttribute('readonly');
    });

    it('does not divert to an invitation when no redirect was given', async () => {
      await renderWithRouter(RegisterPage, { initialPath: '/register' });
      await fillAndSubmit();

      await waitFor(() => expect(registerUser).toHaveBeenCalled());
      expect(screen.queryByText('accept invitation')).not.toBeInTheDocument();
    });
  });

  /*
   * `SIGNUP_MODE=invite`: only an invited address, or one the operator has
   * listed, may make an account. The page says so to anyone who just turns
   * up, with somewhere to ask — and still works for the people it is open to.
   */
  describe('on an invite-only server', () => {
    const TOKEN_PATH = '/invitations/abc123';
    const notice = () => screen.findByRole('status');

    beforeEach(() => {
      providers.mockResolvedValue({
        google: false,
        microsoft: false,
        saml: true,
        signupMode: 'invite',
      });
    });

    it('says CoreTask is invite-only, with a letter to the early-access address', async () => {
      await renderWithRouter(RegisterPage, { initialPath: '/register' });

      const status = await notice();
      expect(within(status).getByText(/coretask is invite-only right now/i)).toBeInTheDocument();
      const link = within(status).getByRole('link', { name: /request early access/i });
      expect(link.getAttribute('href')).toMatch(/^mailto:hello@coretask\.org(\?|$)/);
      expect(screen.queryByText(/no credit card required/i)).not.toBeInTheDocument();
    });

    it('keeps the form, for an address the operator has let in', async () => {
      await renderWithRouter(RegisterPage, { initialPath: '/register' });
      await notice();

      await fillAndSubmit();

      await waitFor(() => expect(registerUser).toHaveBeenCalledWith(VALID));
    });

    it('says nothing of it to someone arriving from an invitation', async () => {
      await renderWithRouter(RegisterPage, {
        initialPath: `/register?redirect=${encodeURIComponent(TOKEN_PATH)}&email=${encodeURIComponent('invited@example-company.com')}`,
      });

      await waitFor(() => expect(providers).toHaveBeenCalled());
      expect(await screen.findByText(/no credit card required/i)).toBeInTheDocument();
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      expect((screen.getByLabelText(/work email/i) as HTMLInputElement).value).toBe(
        'invited@example-company.com',
      );

      await fillAndSubmit();
      await waitFor(() => expect(registerUser).toHaveBeenCalled());
      expect(await screen.findByText('accept invitation')).toBeInTheDocument();
    });

    it('shows the same notice, not a red error, when the API refuses with SIGNUP_CLOSED', async () => {
      // Whatever the page believed: here it never learned the mode.
      providers.mockRejectedValue(new Error('offline'));
      registerError = new ApiError({
        code: 'SIGNUP_CLOSED',
        message: ERROR_CODE_MESSAGES.SIGNUP_CLOSED,
        status: 403,
      });
      await renderWithRouter(RegisterPage, { initialPath: '/register' });

      const status = await notice();
      expect(within(status).getByText(/coretask is invite-only right now/i)).toBeInTheDocument();
      expect(
        within(status).getByRole('link', { name: /request early access/i }),
      ).toBeInTheDocument();
      expect(screen.queryByText(ERROR_CODE_MESSAGES.SIGNUP_CLOSED)).not.toBeInTheDocument();
    });
  });

  it('says nothing about invitations while sign-up is open', async () => {
    await renderWithRouter(RegisterPage, { initialPath: '/register' });

    await waitFor(() => expect(providers).toHaveBeenCalled());
    expect(screen.getByText(/no credit card required/i)).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
