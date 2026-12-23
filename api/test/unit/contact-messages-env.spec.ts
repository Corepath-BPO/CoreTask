import { CONTACT_MESSAGES_UNAVAILABLE_REASON, SMS_UNAVAILABLE_REASON } from '@coretask/contracts';

import { AppConfigService } from '../../src/config/app-config.service';
import { EnvValidationError, parseEnv } from '../../src/config/env';

/** Who may write to people outside the workspace, read from the environment. */
describe('contact message settings', () => {
  const base = {
    NODE_ENV: 'development',
    DATABASE_URL: 'postgresql://coretask:x@db:5432/coretask',
    JWT_ACCESS_SECRET: 'a'.repeat(40),
    JWT_REFRESH_SECRET: 'b'.repeat(40),
  };
  const allowed = '019fc8d5-0000-7000-8000-0000000000aa';
  const other = '019fc8d5-0000-7000-8000-0000000000bb';
  const twilio = {
    TWILIO_ACCOUNT_SID: 'AC-test',
    TWILIO_AUTH_TOKEN: 'token-never-sent',
    TWILIO_FROM_NUMBER: '+17135550100',
  };

  const issues = (env: Record<string, string>): string => {
    try {
      parseEnv({ ...base, ...env });
      return '';
    } catch (error) {
      if (error instanceof EnvValidationError) return error.issues.join('\n');
      throw error;
    }
  };

  const config = (env: Record<string, string>) => {
    const service = Object.create(AppConfigService.prototype) as AppConfigService;
    Object.assign(service, { env: parseEnv({ ...base, ...env }) });
    return service;
  };

  it('lets no workspace write outside until it is named', () => {
    expect(config({}).contactEmailProblem(allowed)).toBe(CONTACT_MESSAGES_UNAVAILABLE_REASON);
    // Carrying texts is not permission to send them.
    expect(config(twilio).contactSmsProblem(allowed)).toBe(CONTACT_MESSAGES_UNAVAILABLE_REASON);
  });

  it('lets the named ones email, and text once Twilio is set up', () => {
    const list = { CONTACT_MESSAGES_WORKSPACE_IDS: ` ${allowed.toUpperCase()} , ` };

    expect(config(list).contactEmailProblem(allowed)).toBeNull();
    expect(config(list).contactEmailProblem(other)).toBe(CONTACT_MESSAGES_UNAVAILABLE_REASON);
    expect(config(list).contactSmsProblem(allowed)).toBe(SMS_UNAVAILABLE_REASON);
    expect(config({ ...list, ...twilio }).contactSmsProblem(allowed)).toBeNull();
  });

  it('refuses to start on half a setting', () => {
    expect(issues(twilio)).toBe('');
    expect(issues({ TWILIO_ACCOUNT_SID: 'AC-test' })).toMatch(/TWILIO_AUTH_TOKEN/);
    expect(issues({ ...twilio, TWILIO_FROM_NUMBER: '' })).toMatch(/TWILIO_MESSAGING_SERVICE_SID/);
    expect(issues({ ...twilio, TWILIO_FROM_NUMBER: '', TWILIO_MESSAGING_SERVICE_SID: 'MG1' })).toBe(
      '',
    );
    expect(issues({ ...twilio, TWILIO_FROM_NUMBER: '713-555-0100' })).toMatch(/\+17135550100/);
    expect(issues({ CONTACT_MESSAGES_WORKSPACE_IDS: 'acme' })).toMatch(/workspace ids/);
  });
});
