import { accountSetupEmail } from '../../src/integrations/email/email.templates';

/**
 * "Set up your account", for a member the Asana import made who has never
 * signed in. The link is a reset link, so it must land on the reset page with
 * the token intact and say it is a set-up, not a reset.
 */
describe('accountSetupEmail', () => {
  const message = accountSetupEmail({
    to: 'nora@example.com',
    name: 'Nora Jackson',
    token: 'abc+/=def',
    workspaceName: 'Texas & Co',
    invitedByName: 'Ernie <IT>',
    expiresAt: '2026-12-24T12:00:00.000Z',
    webUrl: 'https://app.coretask.org/',
  });

  it('links to the reset page with the token encoded, marked as a set-up', () => {
    const link = 'https://app.coretask.org/reset-password?token=abc%2B%2F%3Ddef&setup=1';
    expect(message.text).toContain(link);
    expect(message.html).toContain(link.replace(/&/g, '&amp;'));
  });

  it('says who invited them, to what, and until when', () => {
    expect(message.to).toBe('nora@example.com');
    expect(message.subject).toBe('Ernie <IT> invited you to Texas & Co on CoreTask');
    expect(message.text).toContain('Hi Nora,');
    expect(message.text).toContain('Thu, 24 Dec 2026 12:00:00 GMT');
  });

  it('escapes names in the HTML', () => {
    expect(message.html).toContain('Ernie &lt;IT&gt; invited you to Texas &amp; Co');
    expect(message.html).not.toContain('<IT>');
  });
});
