import { ApiRoutes } from '@coretask/contracts';
import type {
  CreateInboundWebhookPayload,
  InboundWebhook,
  InboundWebhookDetail,
  UpdateInboundWebhookPayload,
} from '@coretask/types';
import { useMutation, useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';

import { ApiError } from '@/lib/api/api-error';
import { apiClient } from '@/lib/api/client';
import { queryClient, queryKeys } from '@/lib/api/query-client';

const routes = ApiRoutes.inboundWebhooks;
const keys = queryKeys.inboundWebhooks;

const report = (error: unknown, fallback: string) =>
  toast.error(error instanceof ApiError ? error.message : fallback);

/** A project's incoming webhook URLs, oldest first. */
export function useInboundWebhooks(workspaceId: string | undefined, projectId: string) {
  return useQuery({
    queryKey: keys.list(workspaceId ?? '', projectId),
    queryFn: () => apiClient.get<InboundWebhook[]>(routes.list(workspaceId as string, projectId)),
    enabled: Boolean(workspaceId && projectId),
  });
}

/**
 * One webhook with the requests it last received. Polled while open, so a
 * test sent from the tool shows up — and its fields can be picked — without
 * a reload.
 */
export function useInboundWebhook(
  workspaceId: string | undefined,
  projectId: string,
  webhookId: string | null,
) {
  return useQuery({
    queryKey: keys.detail(workspaceId ?? '', projectId, webhookId ?? ''),
    queryFn: () =>
      apiClient.get<InboundWebhookDetail>(
        routes.detail(workspaceId as string, projectId, webhookId as string),
      ),
    enabled: Boolean(workspaceId && projectId && webhookId),
    refetchInterval: 5_000,
  });
}

/** Every write answers with the webhook as it now is: keep it, and refresh the list. */
const store = (workspaceId: string, projectId: string) => (webhook: InboundWebhookDetail) => {
  queryClient.setQueryData(keys.detail(workspaceId, projectId, webhook.id), webhook);
  void queryClient.invalidateQueries({ queryKey: keys.list(workspaceId, projectId) });
};

export function useCreateInboundWebhook(workspaceId: string | undefined, projectId: string) {
  return useMutation({
    mutationFn: (payload: CreateInboundWebhookPayload) =>
      apiClient.post<InboundWebhookDetail>(routes.list(workspaceId as string, projectId), payload),
    onSuccess: store(workspaceId as string, projectId),
    onError: (error) => report(error, 'Could not create the webhook.'),
  });
}

export function useUpdateInboundWebhook(
  workspaceId: string | undefined,
  projectId: string,
  webhookId: string,
) {
  return useMutation({
    mutationFn: (payload: UpdateInboundWebhookPayload) =>
      apiClient.patch<InboundWebhookDetail>(
        routes.detail(workspaceId as string, projectId, webhookId),
        payload,
      ),
    onSuccess: store(workspaceId as string, projectId),
    onError: (error) => report(error, 'Could not save the webhook.'),
  });
}

export function useResetInboundWebhookUrl(
  workspaceId: string | undefined,
  projectId: string,
  webhookId: string,
) {
  return useMutation({
    mutationFn: () =>
      apiClient.post<InboundWebhookDetail>(
        routes.resetUrl(workspaceId as string, projectId, webhookId),
      ),
    onSuccess: (webhook) => {
      store(workspaceId as string, projectId)(webhook);
      toast.success('The webhook has a new URL.');
    },
    onError: (error) => report(error, 'Could not give the webhook a new URL.'),
  });
}

export function useDeleteInboundWebhook(workspaceId: string | undefined, projectId: string) {
  return useMutation({
    mutationFn: (webhookId: string) =>
      apiClient.delete<void>(routes.detail(workspaceId as string, projectId, webhookId)),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: keys.list(workspaceId as string, projectId),
      });
      toast.success('Webhook deleted.');
    },
    onError: (error) => report(error, 'Could not delete the webhook.'),
  });
}
