import { ApiRoutes, type ActivityAction, type AdminAuditCategory } from '@coretask/contracts';
import type {
  AdminAuditPage,
  AdminDeactivateResult,
  AdminHandOverPayload,
  AdminInvitationLink,
  AdminMember,
  AdminInsights,
  AdminOverview,
  AdminSignIn,
  AdminTeam,
  RemoveMemberResult,
} from '@coretask/types';

import { apiClient, http } from '@/lib/api/client';

/** The audit log's filters; `undefined` leaves one off. */
export interface AuditFilter {
  category: AdminAuditCategory;
  actorId?: string | undefined;
  action?: ActivityAction | undefined;
  /** Calendar dates, inclusive at both ends. */
  from?: string | undefined;
  to?: string | undefined;
}

/** A filter as query params: dates widened to whole days in the reader's time zone. */
export function auditParams(filter: AuditFilter): Record<string, string> {
  const params: Record<string, string> = { category: filter.category };
  if (filter.actorId) params['actorId'] = filter.actorId;
  if (filter.action) params['action'] = filter.action;
  if (filter.from) params['from'] = new Date(`${filter.from}T00:00:00`).toISOString();
  if (filter.to) {
    const end = new Date(`${filter.to}T00:00:00`);
    end.setDate(end.getDate() + 1);
    params['to'] = end.toISOString();
  }
  return params;
}

export const adminApi = {
  overview: (workspaceId: string): Promise<AdminOverview> =>
    apiClient.get<AdminOverview>(ApiRoutes.admin.overview(workspaceId)),

  members: (workspaceId: string): Promise<AdminMember[]> =>
    apiClient.get<AdminMember[]>(ApiRoutes.admin.members(workspaceId)),

  deactivate: (
    workspaceId: string,
    memberId: string,
    payload: AdminHandOverPayload,
  ): Promise<AdminDeactivateResult> =>
    apiClient.post<AdminDeactivateResult>(
      ApiRoutes.admin.deactivate(workspaceId, memberId),
      payload,
    ),

  reactivate: (workspaceId: string, memberId: string): Promise<AdminMember> =>
    apiClient.post<AdminMember>(ApiRoutes.admin.reactivate(workspaceId, memberId)),

  remove: (
    workspaceId: string,
    memberId: string,
    payload: AdminHandOverPayload,
  ): Promise<RemoveMemberResult> =>
    apiClient.post<RemoveMemberResult>(ApiRoutes.admin.remove(workspaceId, memberId), payload),

  teams: (workspaceId: string): Promise<AdminTeam[]> =>
    apiClient.get<AdminTeam[]>(ApiRoutes.admin.teams(workspaceId)),

  invitationLink: (workspaceId: string, invitationId: string): Promise<AdminInvitationLink> =>
    apiClient.post<AdminInvitationLink>(ApiRoutes.admin.invitationLink(workspaceId, invitationId)),

  auditLog: (workspaceId: string, filter: AuditFilter, before?: string): Promise<AdminAuditPage> =>
    apiClient.get<AdminAuditPage>(ApiRoutes.admin.auditLog(workspaceId), {
      params: { ...auditParams(filter), ...(before ? { before } : {}) },
    }),

  /** The CSV as a file, and whether it stopped at the export limit. */
  auditLogCsv: async (
    workspaceId: string,
    filter: AuditFilter,
  ): Promise<{ blob: Blob; filename: string; truncated: boolean }> => {
    const response = await http.get<Blob>(ApiRoutes.admin.auditLogCsv(workspaceId), {
      params: auditParams(filter),
      responseType: 'blob',
    });
    const disposition = response.headers['content-disposition'] as string | undefined;
    return {
      blob: response.data,
      filename: /filename="([^"]+)"/.exec(disposition ?? '')?.[1] ?? 'audit-log.csv',
      truncated: response.headers['x-export-truncated'] === 'true',
    };
  },

  signIns: (workspaceId: string): Promise<AdminSignIn[]> =>
    apiClient.get<AdminSignIn[]>(ApiRoutes.admin.signIns(workspaceId)),

  insights: (workspaceId: string): Promise<AdminInsights> =>
    apiClient.get<AdminInsights>(ApiRoutes.admin.insights(workspaceId)),
};
