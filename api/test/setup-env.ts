/**
 * Runs before any module is imported (Jest `setupFiles`).
 *
 * Loads the repository `.env` and then fills in test-safe defaults for anything
 * still missing, so `pnpm test` works on a bare checkout without a `.env` file.
 */
import '../src/config/load-env';

process.env['NODE_ENV'] = 'test';
process.env['LOG_LEVEL'] ??= 'silent';

process.env['DATABASE_URL'] ??=
  'postgresql://coretask:coretask_dev_password@localhost:5432/coretask?schema=public';

process.env['JWT_ACCESS_SECRET'] ??= 'test_only_access_secret_at_least_32_characters_long';
process.env['JWT_REFRESH_SECRET'] ??= 'test_only_refresh_secret_at_least_32_characters_long';
process.env['JWT_ACCESS_EXPIRES_IN'] ??= '15m';
process.env['JWT_REFRESH_EXPIRES_IN'] ??= '30d';

// The suites make far more auth calls than a human would; the throttler is
// exercised deliberately in its own case rather than tripping every other test.
/*
 * The suite *is* the browser here.
 *
 * Presigned URLs are signed for the host the client will connect to, and this
 * client runs inside the API container — so the address a real browser uses
 * (localhost:9000, published to the developer's machine) resolves to the
 * container itself and every fetch of a signed URL fails. On the compose
 * network the reachable address is the service name.
 */
// Assigned, not defaulted: the container already carries the browser's value,
// and that is precisely the one this process cannot reach.
process.env['STORAGE_PUBLIC_ENDPOINT'] = process.env['STORAGE_ENDPOINT'] ?? '';

// Assigned, not defaulted: the suites register people freely, whatever a
// developer's own .env says about who may sign up. The cases about an
// invite-only server stand in for the setting themselves.
process.env['SIGNUP_MODE'] = 'open';
process.env['SIGNUP_ALLOWED_EMAILS'] = '';

process.env['RATE_LIMIT_MAX'] = '100000';
process.env['AUTH_RATE_LIMIT_MAX'] = '100000';

// Assigned, not defaulted: the inbound suite addresses mail to this domain and
// signs with this secret, whatever a developer's own .env says.
process.env['INBOUND_EMAIL_DOMAIN'] = 'inbound.coretask.test';
process.env['INBOUND_EMAIL_SECRET'] = 'test_only_inbound_email_secret';

// The webhook suite delivers to a listener on 127.0.0.1, which the policy would
// otherwise refuse as a private address.
process.env['WEBHOOK_ALLOW_PRIVATE_URLS'] ??= 'true';
