/**
 * Machine-readable error codes returned in `ApiErrorResponse.error.code`.
 *
 * Clients branch on these, never on the human-readable `message`.
 */
export const ErrorCode = {
  // Generic
  INTERNAL_SERVER_ERROR: 'INTERNAL_SERVER_ERROR',
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  BAD_REQUEST: 'BAD_REQUEST',
  RESOURCE_NOT_FOUND: 'RESOURCE_NOT_FOUND',
  RESOURCE_CONFLICT: 'RESOURCE_CONFLICT',
  RATE_LIMIT_EXCEEDED: 'RATE_LIMIT_EXCEEDED',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  UNSUPPORTED_MEDIA_TYPE: 'UNSUPPORTED_MEDIA_TYPE',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',

  // Authentication
  UNAUTHORIZED: 'UNAUTHORIZED',
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  ACCESS_TOKEN_EXPIRED: 'ACCESS_TOKEN_EXPIRED',
  ACCESS_TOKEN_INVALID: 'ACCESS_TOKEN_INVALID',
  REFRESH_TOKEN_INVALID: 'REFRESH_TOKEN_INVALID',
  REFRESH_TOKEN_EXPIRED: 'REFRESH_TOKEN_EXPIRED',
  REFRESH_TOKEN_REUSED: 'REFRESH_TOKEN_REUSED',
  EMAIL_ALREADY_REGISTERED: 'EMAIL_ALREADY_REGISTERED',
  /** The server is invite-only, and the address is neither invited nor on its list. */
  SIGNUP_CLOSED: 'SIGNUP_CLOSED',
  ACCOUNT_DISABLED: 'ACCOUNT_DISABLED',
  PASSWORD_RESET_INVALID: 'PASSWORD_RESET_INVALID',
  CURRENT_PASSWORD_INCORRECT: 'CURRENT_PASSWORD_INCORRECT',
  EMAIL_VERIFICATION_INVALID: 'EMAIL_VERIFICATION_INVALID',
  /** The address is unconfirmed: past its deadline, or for an action that needs it confirmed. */
  EMAIL_NOT_VERIFIED: 'EMAIL_NOT_VERIFIED',
  EMAIL_CHANGE_INVALID: 'EMAIL_CHANGE_INVALID',
  /** A sensitive change needs the password (or a code) typed again. */
  REAUTH_REQUIRED: 'REAUTH_REQUIRED',
  /** An account with no password and no second step: only a fresh sign-in proves it is them. */
  RECENT_SIGN_IN_REQUIRED: 'RECENT_SIGN_IN_REQUIRED',
  TWO_FACTOR_CODE_INVALID: 'TWO_FACTOR_CODE_INVALID',
  TWO_FACTOR_CHALLENGE_INVALID: 'TWO_FACTOR_CHALLENGE_INVALID',
  TWO_FACTOR_SETUP_INVALID: 'TWO_FACTOR_SETUP_INVALID',
  TWO_FACTOR_ALREADY_ENABLED: 'TWO_FACTOR_ALREADY_ENABLED',
  TWO_FACTOR_NOT_ENABLED: 'TWO_FACTOR_NOT_ENABLED',
  SESSION_IS_CURRENT: 'SESSION_IS_CURRENT',

  // Single sign-on
  SSO_NOT_CONFIGURED: 'SSO_NOT_CONFIGURED',
  SSO_FAILED: 'SSO_FAILED',
  SSO_EMAIL_UNVERIFIED: 'SSO_EMAIL_UNVERIFIED',
  SSO_ACCOUNT_NOT_FOUND: 'SSO_ACCOUNT_NOT_FOUND',
  /** An account has the address, but never confirmed it: it may not be its owner's. */
  SSO_ACCOUNT_UNCONFIRMED: 'SSO_ACCOUNT_UNCONFIRMED',
  SSO_IDENTITY_IN_USE: 'SSO_IDENTITY_IN_USE',
  SSO_LAST_SIGN_IN_METHOD: 'SSO_LAST_SIGN_IN_METHOD',
  SAML_NOT_CONFIGURED: 'SAML_NOT_CONFIGURED',
  DOMAIN_ALREADY_VERIFIED: 'DOMAIN_ALREADY_VERIFIED',
  DOMAIN_VERIFICATION_FAILED: 'DOMAIN_VERIFICATION_FAILED',

  // Deleting things
  ACCOUNT_OWNS_SHARED_WORKSPACES: 'ACCOUNT_OWNS_SHARED_WORKSPACES',
  CONFIRMATION_MISMATCH: 'CONFIRMATION_MISMATCH',

  // API keys
  API_KEY_INVALID: 'API_KEY_INVALID',
  API_KEY_REVOKED: 'API_KEY_REVOKED',
  API_KEY_EXPIRED: 'API_KEY_EXPIRED',
  API_KEY_NOT_ALLOWED: 'API_KEY_NOT_ALLOWED',
  API_KEY_ROLE_NOT_ALLOWED: 'API_KEY_ROLE_NOT_ALLOWED',
  API_KEY_LIMIT_REACHED: 'API_KEY_LIMIT_REACHED',

  // OAuth apps and their tokens
  OAUTH_TOKEN_INVALID: 'OAUTH_TOKEN_INVALID',
  OAUTH_TOKEN_EXPIRED: 'OAUTH_TOKEN_EXPIRED',
  OAUTH_TOKEN_NOT_ALLOWED: 'OAUTH_TOKEN_NOT_ALLOWED',
  OAUTH_SCOPE_INSUFFICIENT: 'OAUTH_SCOPE_INSUFFICIENT',
  OAUTH_APP_NOT_APPROVED: 'OAUTH_APP_NOT_APPROVED',
  PROJECT_MEMBERSHIP_REQUIRED: 'PROJECT_MEMBERSHIP_REQUIRED',
  OAUTH_APP_LIMIT_REACHED: 'OAUTH_APP_LIMIT_REACHED',
  OAUTH_UNKNOWN_CLIENT: 'OAUTH_UNKNOWN_CLIENT',
  OAUTH_REDIRECT_URI_MISMATCH: 'OAUTH_REDIRECT_URI_MISMATCH',
  OAUTH_INVALID_REQUEST: 'OAUTH_INVALID_REQUEST',
  INTEGRATION_ONLY: 'INTEGRATION_ONLY',
  WEBHOOK_SUBSCRIPTION_LIMIT_REACHED: 'WEBHOOK_SUBSCRIPTION_LIMIT_REACHED',
  WEBHOOK_HANDSHAKE_FAILED: 'WEBHOOK_HANDSHAKE_FAILED',

  // Webhooks
  WEBHOOK_URL_NOT_ALLOWED: 'WEBHOOK_URL_NOT_ALLOWED',
  WEBHOOK_ENDPOINT_LIMIT_REACHED: 'WEBHOOK_ENDPOINT_LIMIT_REACHED',
  /** An incoming webhook's URL that was turned off, or whose project is archived. */
  INBOUND_WEBHOOK_TURNED_OFF: 'INBOUND_WEBHOOK_TURNED_OFF',
  INBOUND_WEBHOOK_LIMIT_REACHED: 'INBOUND_WEBHOOK_LIMIT_REACHED',
  /** The request reached the webhook, but no task could be made from it. */
  INBOUND_WEBHOOK_REFUSED: 'INBOUND_WEBHOOK_REFUSED',

  // Slack
  SLACK_NOT_CONFIGURED: 'SLACK_NOT_CONFIGURED',
  ASANA_NOT_CONFIGURED: 'ASANA_NOT_CONFIGURED',
  SLACK_NOT_CONNECTED: 'SLACK_NOT_CONNECTED',
  SLACK_ALREADY_CONNECTED: 'SLACK_ALREADY_CONNECTED',
  SLACK_INSTALL_INVALID: 'SLACK_INSTALL_INVALID',
  SLACK_LINK_INVALID: 'SLACK_LINK_INVALID',
  SLACK_UNAVAILABLE: 'SLACK_UNAVAILABLE',

  // Idempotent creates
  IDEMPOTENCY_KEY_REUSED: 'IDEMPOTENCY_KEY_REUSED',
  IDEMPOTENCY_IN_PROGRESS: 'IDEMPOTENCY_IN_PROGRESS',

  // Authorization / tenancy
  FORBIDDEN: 'FORBIDDEN',
  WORKSPACE_ACCESS_DENIED: 'WORKSPACE_ACCESS_DENIED',
  WORKSPACE_MEMBERSHIP_DEACTIVATED: 'WORKSPACE_MEMBERSHIP_DEACTIVATED',
  INSUFFICIENT_WORKSPACE_ROLE: 'INSUFFICIENT_WORKSPACE_ROLE',
  WORKSPACE_CONTEXT_REQUIRED: 'WORKSPACE_CONTEXT_REQUIRED',
  /** Used by the realtime gateway; over REST an invisible project is a 404. */
  PROJECT_ACCESS_DENIED: 'PROJECT_ACCESS_DENIED',
  /** The project is visible, but the caller's role inside it is too low. */
  INSUFFICIENT_PROJECT_ROLE: 'INSUFFICIENT_PROJECT_ROLE',
  LAST_PROJECT_ADMIN: 'LAST_PROJECT_ADMIN',

  // Domain
  WORKSPACE_SLUG_TAKEN: 'WORKSPACE_SLUG_TAKEN',
  PROJECT_KEY_TAKEN: 'PROJECT_KEY_TAKEN',
} as const;
export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

/** Default human-readable copy per code. Services may override per call site. */
export const ERROR_CODE_MESSAGES: Record<ErrorCode, string> = {
  INTERNAL_SERVER_ERROR: 'An unexpected error occurred. Please try again.',
  VALIDATION_FAILED: 'The submitted data is invalid.',
  BAD_REQUEST: 'The request could not be processed.',
  RESOURCE_NOT_FOUND: 'The requested resource could not be found.',
  RESOURCE_CONFLICT: 'The resource conflicts with an existing record.',
  RATE_LIMIT_EXCEEDED: 'Too many requests. Please slow down and try again shortly.',
  PAYLOAD_TOO_LARGE: 'The uploaded payload exceeds the maximum allowed size.',
  UNSUPPORTED_MEDIA_TYPE: 'The provided file type is not supported.',
  SERVICE_UNAVAILABLE: 'A required service is temporarily unavailable.',

  UNAUTHORIZED: 'Authentication is required to access this resource.',
  INVALID_CREDENTIALS: 'The e-mail address or password is incorrect.',
  ACCESS_TOKEN_EXPIRED: 'The access token has expired.',
  ACCESS_TOKEN_INVALID: 'The access token is invalid.',
  REFRESH_TOKEN_INVALID: 'The refresh token is invalid.',
  REFRESH_TOKEN_EXPIRED: 'The refresh token has expired.',
  REFRESH_TOKEN_REUSED: 'The refresh token has already been used. All sessions were revoked.',
  EMAIL_ALREADY_REGISTERED: 'An account with this e-mail address already exists.',
  SIGNUP_CLOSED:
    'CoreTask is invite-only right now. Ask a workspace admin to invite you, or request early access.',
  ACCOUNT_DISABLED: 'This account has been disabled.',
  PASSWORD_RESET_INVALID: 'This reset link is invalid, used or expired. Ask for a new one.',
  CURRENT_PASSWORD_INCORRECT: 'Your current password is not right.',
  EMAIL_VERIFICATION_INVALID:
    'This confirmation link is invalid, used or expired. Send a new one from Settings.',
  EMAIL_NOT_VERIFIED:
    'Confirm your e-mail address first. Use the link we sent you, or send a new one from Settings.',
  EMAIL_CHANGE_INVALID: 'This link is invalid, used or expired. Ask for a new one from Settings.',
  REAUTH_REQUIRED: 'Confirm it is you: enter your password.',
  RECENT_SIGN_IN_REQUIRED:
    'For your security, sign in again, then come back and try this within 15 minutes.',
  TWO_FACTOR_CODE_INVALID: 'That code is not right. Check your authenticator app and try again.',
  TWO_FACTOR_CHALLENGE_INVALID: 'This sign-in took too long. Start again.',
  TWO_FACTOR_SETUP_INVALID: 'The setup took too long. Start again.',
  TWO_FACTOR_ALREADY_ENABLED: 'Two-step verification is already on.',
  TWO_FACTOR_NOT_ENABLED: 'Two-step verification is not on.',
  SESSION_IS_CURRENT: 'That is this session. Sign out instead.',

  SSO_NOT_CONFIGURED: 'This CoreTask server does not offer that way to sign in.',
  SSO_FAILED: 'Signing in with that provider did not finish. Try again.',
  SSO_EMAIL_UNVERIFIED:
    'That account’s e-mail address is not verified by its provider. Sign in with your password, then connect it from Settings.',
  SSO_ACCOUNT_NOT_FOUND:
    'No CoreTask account is connected to that sign-in. Sign in another way, or ask a workspace admin to invite you.',
  SSO_ACCOUNT_UNCONFIRMED:
    'A CoreTask account already uses this address, but the address was never confirmed. Confirm it from the e-mail we sent, or use “Forgot password?”, then try again.',
  SSO_IDENTITY_IN_USE: 'That account is already connected to a different CoreTask account.',
  SSO_LAST_SIGN_IN_METHOD:
    'This is your only way to sign in. Set a password before disconnecting it.',
  SAML_NOT_CONFIGURED: 'This workspace does not have single sign-on turned on.',
  DOMAIN_ALREADY_VERIFIED: 'Another workspace has already verified that domain.',
  DOMAIN_VERIFICATION_FAILED:
    'The TXT record was not found. DNS changes can take a while to show up; try again later.',

  ACCOUNT_OWNS_SHARED_WORKSPACES:
    'You own workspaces other people use. Transfer them to someone else, or delete them, first.',
  CONFIRMATION_MISMATCH: 'What you typed does not match. Type it exactly as shown.',

  API_KEY_INVALID: 'The API key is not recognised.',
  API_KEY_REVOKED: 'The API key has been revoked.',
  API_KEY_EXPIRED: 'The API key has expired.',
  API_KEY_NOT_ALLOWED: 'This action needs a signed-in person, not an API key.',
  API_KEY_ROLE_NOT_ALLOWED: 'An API key can be a guest, a member or a manager.',
  API_KEY_LIMIT_REACHED: 'This workspace already has the maximum number of API keys.',

  OAUTH_TOKEN_INVALID: 'The access token is not recognised, or the app was disconnected.',
  OAUTH_TOKEN_EXPIRED: 'The access token has expired. Use the refresh token for a new one.',
  OAUTH_TOKEN_NOT_ALLOWED: 'This action needs a signed-in person, not an app.',
  OAUTH_SCOPE_INSUFFICIENT:
    'This app was allowed to read only. Connect it again with the access it needs to make changes.',
  OAUTH_APP_NOT_APPROVED:
    'This workspace’s admins have not approved this app. Ask one to add it to the app directory.',
  PROJECT_MEMBERSHIP_REQUIRED: 'Join the project first — only its members hear from it.',
  OAUTH_APP_LIMIT_REACHED: 'You already have the maximum number of OAuth apps.',
  OAUTH_UNKNOWN_CLIENT: 'This app is not registered with CoreTask.',
  OAUTH_REDIRECT_URI_MISMATCH: 'The app asked to send you somewhere it did not register.',
  OAUTH_INVALID_REQUEST: 'The app sent an authorization request CoreTask cannot accept.',
  INTEGRATION_ONLY:
    'Webhook subscriptions are made by API keys and OAuth apps. People add webhooks in Settings.',
  WEBHOOK_SUBSCRIPTION_LIMIT_REACHED:
    'This integration already has the maximum number of webhook subscriptions.',
  WEBHOOK_HANDSHAKE_FAILED:
    'The URL did not confirm the subscription: it must answer 2xx with the X-Hook-Secret header it was sent.',

  WEBHOOK_URL_NOT_ALLOWED: 'CoreTask cannot send webhooks to that address.',
  WEBHOOK_ENDPOINT_LIMIT_REACHED:
    'This workspace already has the maximum number of webhook endpoints.',
  INBOUND_WEBHOOK_TURNED_OFF: 'This webhook URL is turned off.',
  INBOUND_WEBHOOK_LIMIT_REACHED:
    'This project already has the maximum number of incoming webhooks.',
  INBOUND_WEBHOOK_REFUSED: 'No task could be made from this request.',

  SLACK_NOT_CONFIGURED: 'This CoreTask server has no Slack app set up.',
  ASANA_NOT_CONFIGURED: 'This CoreTask server has no Asana access token set up.',
  SLACK_NOT_CONNECTED: 'Slack is not connected to this workspace.',
  SLACK_ALREADY_CONNECTED: 'That Slack workspace is already connected to CoreTask.',
  SLACK_INSTALL_INVALID:
    'This Slack install link is invalid or expired. Start again from CoreTask.',
  SLACK_LINK_INVALID:
    'This link is invalid or expired. Ask for a new one in Slack with /coretask link.',
  SLACK_UNAVAILABLE: 'Slack did not answer as expected. Try again in a moment.',

  IDEMPOTENCY_KEY_REUSED: 'This Idempotency-Key was already used for a different request.',
  IDEMPOTENCY_IN_PROGRESS: 'A request with this Idempotency-Key is still being processed.',

  FORBIDDEN: 'You do not have permission to perform this action.',
  WORKSPACE_ACCESS_DENIED: 'You are not a member of this workspace.',
  WORKSPACE_MEMBERSHIP_DEACTIVATED: 'A super admin has deactivated your access to this workspace.',
  INSUFFICIENT_WORKSPACE_ROLE: 'Your workspace role does not allow this action.',
  WORKSPACE_CONTEXT_REQUIRED: 'A workspace context is required for this request.',
  PROJECT_ACCESS_DENIED: 'You do not have access to this project.',
  INSUFFICIENT_PROJECT_ROLE: 'Your role in this project does not allow this action.',
  LAST_PROJECT_ADMIN: 'A private project must keep at least one admin.',

  WORKSPACE_SLUG_TAKEN: 'That workspace URL is already in use.',
  PROJECT_KEY_TAKEN: 'That project key is already in use in this workspace.',
};
