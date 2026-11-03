import type { UpdateAsanaSyncInput } from '@coretask/types';
import { useMutation, useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';

import { ApiError } from '@/lib/api/api-error';
import { queryClient, queryKeys } from '@/lib/api/query-client';

import { asanaSyncApi } from '../api/asana-sync.api';

const keyOf = (workspaceId: string | undefined) => [
  ...queryKeys.workspaces.admin(workspaceId ?? ''),
  'asana-sync',
];

function reportError(error: unknown, fallback: string) {
  toast.error(error instanceof ApiError ? error.message : fallback);
}

/** The status and the changes list both, after anything that moves either. */
function refresh(workspaceId: string | undefined) {
  return queryClient.invalidateQueries({ queryKey: keyOf(workspaceId) });
}

/** Super admins only; the console gates on role so nobody else starts a 403. */
export function useAsanaSync(workspaceId: string | undefined) {
  return useQuery({
    queryKey: [...keyOf(workspaceId), 'status'],
    queryFn: () => asanaSyncApi.status(workspaceId as string),
    enabled: Boolean(workspaceId),
    // Sending happens in the background: what it last did shows without a reload.
    refetchInterval: 30_000,
  });
}

/** Changes still to go, and those that need a look. */
export function useAsanaSyncChanges(workspaceId: string | undefined) {
  return useQuery({
    queryKey: [...keyOf(workspaceId), 'changes'],
    queryFn: () => asanaSyncApi.changes(workspaceId as string),
    enabled: Boolean(workspaceId),
    refetchInterval: 30_000,
  });
}

export function useUpdateAsanaSync(workspaceId: string | undefined) {
  return useMutation({
    mutationFn: (input: UpdateAsanaSyncInput) => asanaSyncApi.update(workspaceId as string, input),
    onSuccess: async (status, input) => {
      await refresh(workspaceId);
      if (input.enabled === true) toast.success('Changes made here now go to Asana.');
      else if (input.enabled === false) toast.success('Changes made here stay in CoreTask.');
      else
        toast.success(
          status.toAsana.allProjects ? 'Every project from Asana sends.' : 'Projects saved.',
        );
    },
    onError: (error) => reportError(error, 'Could not change syncing with Asana.'),
  });
}

export function useRetryAsanaChange(workspaceId: string | undefined) {
  return useMutation({
    mutationFn: (changeId: string) => asanaSyncApi.retry(workspaceId as string, changeId),
    onSuccess: async () => {
      await refresh(workspaceId);
      toast.success('Sending it again.');
    },
    onError: (error) => reportError(error, 'Could not send that change again.'),
  });
}

export function useDismissAsanaChange(workspaceId: string | undefined) {
  return useMutation({
    mutationFn: (changeId: string) => asanaSyncApi.dismiss(workspaceId as string, changeId),
    onSuccess: () => refresh(workspaceId),
    onError: (error) => reportError(error, 'Could not put that change aside.'),
  });
}

export function useDiscardPendingAsanaChanges(workspaceId: string | undefined) {
  return useMutation({
    mutationFn: () => asanaSyncApi.discardPending(workspaceId as string),
    onSuccess: async ({ discarded }) => {
      await refresh(workspaceId);
      toast.success(`${discarded} ${discarded === 1 ? 'change' : 'changes'} put aside.`);
    },
    onError: (error) => reportError(error, 'Could not put those changes aside.'),
  });
}
