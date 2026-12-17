import { ApiRoutes } from '@coretask/contracts';
import type { ProjectOrder, SetProjectOrderPayload, StarredProject } from '@coretask/types';
import { useMutation, useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';

import { ApiError } from '@/lib/api/api-error';
import { apiClient } from '@/lib/api/client';
import { queryClient, queryKeys } from '@/lib/api/query-client';

const starsApi = {
  list: (workspaceId: string) =>
    apiClient.get<StarredProject[]>(ApiRoutes.starredProjects(workspaceId)),
  star: (workspaceId: string, projectId: string) =>
    apiClient.put<StarredProject[]>(ApiRoutes.projectStar(workspaceId, projectId)),
  unstar: (workspaceId: string, projectId: string) =>
    apiClient.delete<StarredProject[]>(ApiRoutes.projectStar(workspaceId, projectId)),
  order: (workspaceId: string) => apiClient.get<ProjectOrder>(ApiRoutes.projectOrder(workspaceId)),
  setOrder: (workspaceId: string, payload: SetProjectOrderPayload) =>
    apiClient.put<ProjectOrder>(ApiRoutes.projectOrder(workspaceId), payload),
};

/** The reader's own Browse projects order — personal, like a star. */
export function useProjectOrder(workspaceId: string | undefined) {
  return useQuery({
    queryKey: queryKeys.projects.order(workspaceId ?? ''),
    queryFn: () => starsApi.order(workspaceId as string),
    enabled: Boolean(workspaceId),
    // Only the reader changes it, and every change writes the cache first.
    staleTime: 5 * 60_000,
  });
}

/**
 * Saves a new order. The list moves at once, before the request lands, so a
 * dropped row never jumps back while it saves; a refused save puts it back.
 */
export function useSetProjectOrder(workspaceId: string | undefined) {
  const key = queryKeys.projects.order(workspaceId ?? '');

  return useMutation({
    mutationFn: (projectIds: string[]) => starsApi.setOrder(workspaceId as string, { projectIds }),
    onMutate: async (projectIds) => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<ProjectOrder>(key);
      queryClient.setQueryData<ProjectOrder>(key, { projectIds });
      return { previous };
    },
    onSuccess: (saved) => queryClient.setQueryData(key, saved),
    onError: (error, _projectIds, context) => {
      if (context?.previous) queryClient.setQueryData(key, context.previous);
      toast.error(error instanceof ApiError ? error.message : 'Could not save the project order.');
    },
  });
}

export function useStarredProjects(workspaceId: string | undefined) {
  return useQuery({
    queryKey: queryKeys.projects.starred(workspaceId ?? ''),
    queryFn: () => starsApi.list(workspaceId as string),
    enabled: Boolean(workspaceId),
    // The sidebar reads this on every page; it changes only when the reader
    // stars something, which writes the answer straight into the cache.
    staleTime: 5 * 60_000,
  });
}

/** Whether a project is starred, and the toggle — for a header or a row. */
export function useProjectStar(workspaceId: string | undefined, projectId: string) {
  const { data } = useStarredProjects(workspaceId);
  const starred = data?.some((project) => project.id === projectId) ?? false;
  const key = queryKeys.projects.starred(workspaceId ?? '');

  const toggle = useMutation({
    mutationFn: (next: boolean) =>
      next
        ? starsApi.star(workspaceId as string, projectId)
        : starsApi.unstar(workspaceId as string, projectId),
    onSuccess: (list) => queryClient.setQueryData(key, list),
    onError: (error) =>
      toast.error(error instanceof ApiError ? error.message : 'Could not change the star.'),
  });

  return {
    starred,
    pending: toggle.isPending,
    toggle: () => toggle.mutate(!starred),
  };
}
