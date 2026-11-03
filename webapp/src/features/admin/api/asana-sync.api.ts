import { ApiRoutes } from '@coretask/contracts';
import type {
  AsanaSyncChange,
  AsanaSyncChangeStatus,
  AsanaSyncStatus,
  UpdateAsanaSyncInput,
} from '@coretask/types';

import { apiClient } from '@/lib/api/client';

/** Admin console › Apps › Asana sync. */
export const asanaSyncApi = {
  status: (workspaceId: string): Promise<AsanaSyncStatus> =>
    apiClient.get<AsanaSyncStatus>(ApiRoutes.asanaSync.status(workspaceId)),

  update: (workspaceId: string, input: UpdateAsanaSyncInput): Promise<AsanaSyncStatus> =>
    apiClient.patch<AsanaSyncStatus>(ApiRoutes.asanaSync.status(workspaceId), input),

  changes: (workspaceId: string, status?: AsanaSyncChangeStatus): Promise<AsanaSyncChange[]> =>
    apiClient.get<AsanaSyncChange[]>(ApiRoutes.asanaSync.changes(workspaceId), {
      params: status ? { status } : undefined,
    }),

  retry: (workspaceId: string, changeId: string): Promise<AsanaSyncChange> =>
    apiClient.post<AsanaSyncChange>(ApiRoutes.asanaSync.retry(workspaceId, changeId)),

  dismiss: (workspaceId: string, changeId: string): Promise<AsanaSyncChange> =>
    apiClient.post<AsanaSyncChange>(ApiRoutes.asanaSync.dismiss(workspaceId, changeId)),

  discardPending: (workspaceId: string): Promise<{ discarded: number }> =>
    apiClient.post<{ discarded: number }>(ApiRoutes.asanaSync.discardPending(workspaceId)),
};
