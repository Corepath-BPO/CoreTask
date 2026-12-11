/** Where "Request early access" writes to while the server is invite-only. */
export const EARLY_ACCESS_EMAIL = 'hello@coretask.org';

/**
 * Whether sign-up was reached from an invitation: the accept page sends
 * people with no account here with the invited address and the way back.
 */
export function arrivedFromInvitation(search: { redirect?: string; email?: string }): boolean {
  return Boolean(search.email) || (search.redirect?.startsWith('/invitations/') ?? false);
}
