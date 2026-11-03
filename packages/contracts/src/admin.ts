import { ActivityAction, ActivityEntity } from './enums.js';

/**
 * The admin console's audit log: which lines of the activity trail count as
 * administration, and how much of it one request may read.
 */

/** "Admin and security" shows these; "Everything" shows the whole trail. */
export const AdminAuditCategory = {
  ADMIN: 'ADMIN',
  ALL: 'ALL',
} as const;
export type AdminAuditCategory = (typeof AdminAuditCategory)[keyof typeof AdminAuditCategory];
export const ADMIN_AUDIT_CATEGORIES = Object.values(AdminAuditCategory);

/**
 * Lines about the workspace itself, its people, teams, keys and webhooks.
 * Every line recorded against these is administration: work items have
 * entities of their own.
 */
export const ADMIN_AUDIT_ENTITIES: readonly ActivityEntity[] = [
  ActivityEntity.WORKSPACE,
  ActivityEntity.WORKSPACE_MEMBER,
  ActivityEntity.TEAM,
  ActivityEntity.API_KEY,
  ActivityEntity.WEBHOOK_ENDPOINT,
  ActivityEntity.USER,
];

/**
 * A project's lines count only when they change who is in it or whether it
 * exists, as Asana's audit log records them; edits to its work do not.
 */
export const ADMIN_AUDIT_PROJECT_ACTIONS: readonly ActivityAction[] = [
  ActivityAction.MEMBER_ADDED,
  ActivityAction.MEMBER_REMOVED,
  ActivityAction.MEMBER_ROLE_CHANGED,
  ActivityAction.DELETED,
  ActivityAction.ARCHIVED,
  ActivityAction.RESTORED,
];

/** One page of the audit log. */
export const ADMIN_AUDIT_PAGE_LIMIT = 50;
/** The CSV export stops here, newest first; the console says so when it does. */
export const ADMIN_AUDIT_EXPORT_LIMIT = 10_000;
/** The sign-in list shows this many of the most recent sessions. */
export const ADMIN_SIGN_IN_LIMIT = 200;
/** Insights look back this many weeks. */
export const ADMIN_INSIGHT_WEEKS = 12;
