import type {
  BulkWorkItemPayload,
  CreateWorkItemPayload,
  MoveWorkItemPayload,
  ProjectWorkItem,
  ProjectWorkItemPage,
  ProjectWorkItemQuery,
  ReplaceAssigneePayload,
  UpdateWorkItemPayload,
} from '@coretask/types';
import { useMutation, useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';

import { ApiError } from '@/lib/api/api-error';
import { queryClient, queryKeys } from '@/lib/api/query-client';
import {
  moveInWorkLists,
  placeWorkItem,
  refreshWork,
  restoreWorkLists,
  snapshotWorkLists,
  workChangeFilters,
} from '@/lib/api/work-refresh';

import { workItemsApi } from '../api/work-items.api';
import { nextCorrelationId } from '../lib/correlation';

function reportError(error: unknown, fallback: string) {
  toast.error(error instanceof ApiError ? error.message : fallback);
}

/**
 * Everything that draws this project, refreshed together: its rows in every
 * family that still keeps them (`workItems`, `tasks`, the older
 * `projectViews` rows) and its task counts — see `workChangeFilters`.
 *
 * Not awaited by the mutations below. The server's answer is written into the
 * cache first, so the change is on screen when the request returns; this
 * catches up the rollups and anything else derived from the whole set.
 * Awaiting it kept a dialog open, or a cell on its old value, until every list
 * had been read again: three to four seconds on production for one assignment.
 */
function invalidateProjectWork(workspaceId: string, projectId: string): void {
  void refreshWork(workChangeFilters(workspaceId, projectId));
}

/** Every item of the project that matches, not a first page: see `listAll`. */
export function useProjectWorkItems(
  workspaceId: string | undefined,
  projectId: string,
  query: Omit<ProjectWorkItemQuery, 'cursor' | 'limit'> = {},
) {
  return useQuery<ProjectWorkItemPage>({
    queryKey: queryKeys.workItems.list(
      workspaceId ?? '',
      projectId,
      query as Record<string, unknown>,
    ),
    queryFn: () => workItemsApi.listAll(workspaceId as string, projectId, query),
    enabled: Boolean(workspaceId && projectId),
  });
}

export function useProjectWorkItem(
  workspaceId: string | undefined,
  projectId: string,
  workItemId: string | null,
) {
  return useQuery<ProjectWorkItem>({
    queryKey: queryKeys.workItems.detail(workspaceId ?? '', projectId, workItemId ?? ''),
    queryFn: () => workItemsApi.get(workspaceId as string, projectId, workItemId as string),
    enabled: Boolean(workspaceId && projectId && workItemId),
  });
}

/**
 * The one creation mutation.
 *
 * The List toolbar, the List section rows, the Board toolbar and the Board
 * columns all call this. A second hook that happened to do the same thing is
 * how the two views drifted until only one of them could create anything.
 */
export function useCreateProjectWorkItem(workspaceId: string | undefined, projectId: string) {
  return useMutation({
    /*
     * Stamped here rather than by the caller. Every write needs one, and the
     * server echoes it on the broadcast so this client can recognise its own
     * change and skip refetching what it already has — see `useProjectRealtime`.
     */
    mutationFn: (payload: CreateWorkItemPayload) =>
      workItemsApi.create(workspaceId as string, projectId, {
        correlationId: nextCorrelationId(),
        ...payload,
      }),
    onSuccess: (item) => {
      // In the list the moment it exists, not a full re-read later.
      placeWorkItem(workspaceId as string, projectId, item);
      invalidateProjectWork(workspaceId as string, projectId);
    },
    onError: (error) => reportError(error, 'Could not create that.'),
  });
}

export function useUpdateProjectWorkItem(workspaceId: string | undefined, projectId: string) {
  return useMutation({
    /*
     * Stamped like every other write here. Without it this tab took the echo
     * of its own edit for somebody else's and read the project again for it —
     * a second and third full refresh on top of its own.
     */
    mutationFn: ({ workItemId, payload }: { workItemId: string; payload: UpdateWorkItemPayload }) =>
      workItemsApi.update(workspaceId as string, projectId, workItemId, {
        correlationId: nextCorrelationId(),
        ...payload,
      }),
    onSuccess: (item) => {
      // The response *is* the new state: written into the detail and into
      // every list it sits in, so the cell changes when the request returns.
      queryClient.setQueryData(
        queryKeys.workItems.detail(workspaceId as string, projectId, item.id),
        item,
      );
      placeWorkItem(workspaceId as string, projectId, item);
      invalidateProjectWork(workspaceId as string, projectId);
    },
    onError: (error) => reportError(error, 'Could not save that change.'),
  });
}

/**
 * One change applied to a selection.
 *
 * A single correlation id for the whole request: the server echoes it on every
 * row's socket event, so this tab recognises all of them as its own and does
 * one refresh instead of one per row.
 */
export function useBulkUpdateWorkItems(workspaceId: string | undefined, projectId: string) {
  return useMutation({
    mutationFn: (payload: BulkWorkItemPayload) =>
      workItemsApi.bulk(workspaceId as string, projectId, {
        correlationId: nextCorrelationId(),
        ...payload,
      }),
    onSuccess: () => invalidateProjectWork(workspaceId as string, projectId),
    onError: (error) => reportError(error, 'Could not update those.'),
  });
}

/** How many rows assigned to someone Find and replace would hand over. */
export function useAssignedCount(
  workspaceId: string | undefined,
  projectId: string,
  userId: string | null,
  includeCompleted: boolean,
) {
  return useQuery({
    queryKey: queryKeys.workItems.assigned(
      workspaceId ?? '',
      projectId,
      userId ?? '',
      includeCompleted,
    ),
    queryFn: async () => {
      const { remaining } = await workItemsApi.replaceAssignee(workspaceId as string, projectId, {
        fromUserId: userId as string,
        toUserId: null,
        includeCompleted,
        dryRun: true,
      });
      return remaining;
    },
    enabled: Boolean(workspaceId && projectId && userId),
  });
}

/**
 * Find and replace on the Assignee column, to the last row.
 *
 * The server hands over a hundred rows a request and says how many are left,
 * so this asks again until none are, telling `onProgress` as it goes. One
 * correlation id across the requests, as for a bulk edit, so this tab takes
 * every row's socket event as its own. Refreshed when it stops, whether or
 * not it finished: the rows already handed over have changed either way.
 */
export function useReplaceAssignee(workspaceId: string | undefined, projectId: string) {
  return useMutation({
    mutationFn: async ({
      onProgress,
      ...payload
    }: Omit<ReplaceAssigneePayload, 'dryRun' | 'correlationId'> & {
      onProgress?: (done: number, total: number) => void;
    }) => {
      const correlationId = nextCorrelationId();
      let done = 0;
      for (;;) {
        const { replaced, remaining } = await workItemsApi.replaceAssignee(
          workspaceId as string,
          projectId,
          { ...payload, correlationId },
        );
        done += replaced;
        onProgress?.(done, done + remaining);
        if (remaining === 0 || replaced === 0) return done;
      }
    },
    onSettled: () => invalidateProjectWork(workspaceId as string, projectId),
    onError: (error) => reportError(error, 'Could not replace the assignee.'),
  });
}

export function useMoveProjectWorkItem(workspaceId: string | undefined, projectId: string) {
  return useMutation({
    mutationFn: ({ workItemId, payload }: { workItemId: string; payload: MoveWorkItemPayload }) =>
      workItemsApi.move(workspaceId as string, projectId, workItemId, {
        correlationId: nextCorrelationId(),
        ...payload,
      }),
    /*
     * Drawn where it was dropped at once, and put back if the server refuses.
     * A read already in flight is cancelled first: it was asked for before
     * the drop, and landing after it would put the card back for a moment.
     * The refresh after the move reads it again.
     */
    onMutate: async ({ workItemId, payload }) => {
      await queryClient.cancelQueries({
        queryKey: queryKeys.workItems.all(workspaceId as string, projectId),
      });
      const before = snapshotWorkLists(workspaceId as string, projectId);
      moveInWorkLists(
        workspaceId as string,
        projectId,
        workItemId,
        payload.targetSectionId,
        payload.afterId,
      );
      return { before };
    },
    onSuccess: (item) => {
      placeWorkItem(workspaceId as string, projectId, item);
      invalidateProjectWork(workspaceId as string, projectId);
    },
    onError: (error, _variables, context) => {
      if (context) restoreWorkLists(context.before);
      reportError(error, 'Could not move that.');
    },
  });
}
