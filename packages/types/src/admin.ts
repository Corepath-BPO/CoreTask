import type { SignInMethod, WorkspaceRole } from '@coretask/contracts';

import type { ActivityEntry } from './activity.js';

/**
 * The admin console: what a workspace's super admins see of it as a whole.
 * Every shape here is served under `/workspaces/:id/admin`, to super admins
 * (and the owner) only.
 */

/** Ways an account can sign in, as the console lists them. */
export type AdminSignInMethod = 'PASSWORD' | 'GOOGLE' | 'MICROSOFT' | 'SAML';

/**
 * - `ACTIVE`: can open the workspace.
 * - `DEACTIVATED`: a super admin cut their access off; the membership stays.
 * - `NOT_SIGNED_UP`: an account made for them (by the Asana import, say) that
 *   has never signed in and has no way to yet.
 */
export type AdminMemberStatus = 'ACTIVE' | 'DEACTIVATED' | 'NOT_SIGNED_UP';

export interface AdminPersonRef {
  id: string;
  name: string;
}

export interface AdminMember {
  /** The membership's id, which the member endpoints address. */
  id: string;
  role: WorkspaceRole;
  status: AdminMemberStatus;
  joinedAt: string;
  invitedBy: AdminPersonRef | null;
  deactivatedAt: string | null;
  deactivatedBy: AdminPersonRef | null;
  user: {
    id: string;
    name: string;
    email: string;
    avatarUrl: string | null;
    jobTitle: string | null;
    /** The last sign-in or session refresh anywhere in CoreTask. */
    lastActiveAt: string | null;
    twoFactorEnabled: boolean;
    emailVerified: boolean;
    signInMethods: AdminSignInMethod[];
  };
  /** Open work assigned to them here. */
  openTasks: number;
  openTickets: number;
}

export interface AdminOverview {
  workspace: {
    id: string;
    name: string;
    createdAt: string;
    owner: { id: string; name: string; email: string } | null;
  };
  people: {
    /** Every membership of a person, whatever its status. */
    total: number;
    active: number;
    deactivated: number;
    notSignedUp: number;
    byRole: Record<WorkspaceRole, number>;
    activeLast7Days: number;
    activeLast30Days: number;
    twoFactorEnabled: number;
  };
  invitations: { pending: number; expired: number };
  teams: number;
  projects: { active: number; archived: number };
  tasks: { open: number; createdLast30Days: number; completedLast30Days: number };
  storage: { files: number; bytes: number };
  automations: { active: number; runsLast7Days: number; failedLast7Days: number };
  sso: { configured: boolean; enabled: boolean; verifiedDomains: string[] };
  /** Null when this workspace never imported from Asana. */
  asana: {
    liveSync: boolean;
    lastRun: { status: string; startedAt: string | null; finishedAt: string | null } | null;
  } | null;
}

export interface AdminTeam {
  id: string;
  name: string;
  description: string | null;
  color: string;
  lead: { id: string; name: string; avatarUrl: string | null } | null;
  memberCount: number;
  projectCount: number;
  createdAt: string;
}

/** Deactivating or removing someone, and who gets their open work. */
export interface AdminHandOverPayload {
  /** An active member to take their open tasks and tickets; omitted, they are unassigned. */
  reassignToUserId?: string | null;
}

export interface AdminDeactivateResult {
  member: AdminMember;
  tasksReassigned: number;
  ticketsReassigned: number;
  tasksUnassigned: number;
  ticketsUnassigned: number;
}

/**
 * A fresh link for a pending invitation, for a super admin to pass on by hand
 * when e-mail does not reach them. Issuing one replaces the previous link.
 */
export interface AdminInvitationLink {
  url: string;
  expiresAt: string;
}

/** A line of the audit log: an activity line, with the project it belongs to. */
export interface AdminAuditEntry extends ActivityEntry {
  project: { id: string; name: string } | null;
  /**
   * The person a membership or account line is about, such as whose role
   * changed. Null for every other line, and for an invitation, whose summary
   * names the address.
   */
  subject: { id: string; name: string } | null;
}

export interface AdminAuditPage {
  items: AdminAuditEntry[];
  /** Pass back as `before` for older lines; null when there are none. */
  nextCursor: string | null;
}

/**
 * One sign-in by a member of the workspace: a session, from the sign-in that
 * started it to its latest refresh. Sessions belong to the account, not the
 * workspace, so this lists the members' sign-ins anywhere in CoreTask.
 */
export interface AdminSignIn {
  sessionId: string;
  user: { id: string; name: string; email: string; avatarUrl: string | null };
  method: SignInMethod;
  startedAt: string;
  /** The latest refresh: when the session was last in use. */
  lastSeenAt: string;
  ipAddress: string | null;
  userAgent: string | null;
  /** Still able to refresh: neither signed out nor expired. */
  active: boolean;
}

export interface AdminInsightWeek {
  /** The Monday the week starts on, as a calendar date (UTC). */
  weekStart: string;
  tasksCreated: number;
  tasksCompleted: number;
  /** People who did anything that left a line in the activity trail. */
  activePeople: number;
  automationRuns: number;
  automationFailures: number;
}

export interface AdminInsights {
  weeks: AdminInsightWeek[];
  /** The busiest projects of the last 30 days, by tasks completed. */
  projects: {
    id: string;
    name: string;
    color: string;
    completed: number;
    created: number;
    open: number;
    overdue: number;
  }[];
  /** The most active people of the last 30 days, by activity lines. */
  people: {
    id: string;
    name: string;
    avatarUrl: string | null;
    actions: number;
    completed: number;
  }[];
  /** Open top-level tasks past their due date. */
  overdueOpen: number;
}
