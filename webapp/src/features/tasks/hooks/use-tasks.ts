import type {
  CreateTaskPayload,
  MoveTaskPayload,
  Task,
  TaskDetail,
  UpdateTaskPayload,
} from '@coretask/types';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';

import { nextCorrelationId } from '@/features/work-items/lib/correlation';
import { ApiError } from '@/lib/api/api-error';
import { queryClient, queryKeys } from '@/lib/api/query-client';
import { refreshWork, workChangeFilters } from '@/lib/api/work-refresh';

import { tasksApi, type TaskListParams } from '../api/tasks.api';
import type { TaskGroups } from '../lib/resolve-task-drop';

function reportError(error: unknown, fallback: string) {
  toast.error(error instanceof ApiError ? error.message : fallback);
}

/**
 * Every task query for a workspace, the rows of its projects' lists and
 * boards, and the projects' task counts — see `workChangeFilters`. Not the
 * saved views, field metadata or stars under the same prefixes, which no task
 * edit changes.
 */
function invalidateTasks(workspaceId: string) {
  return refreshWork(workChangeFilters(workspaceId));
}

export function useTasks(workspaceId: string | undefined, params: TaskListParams) {
  return useQuery({
    queryKey: queryKeys.tasks.list(workspaceId ?? '', params as Record<string, unknown>),
    queryFn: () => tasksApi.list(workspaceId as string, params),
    enabled: Boolean(workspaceId),
    placeholderData: keepPreviousData,
  });
}

/** `useTasks` for every page of the filter at once; see `tasksApi.listAll`. */
export function useAllTasks(
  workspaceId: string | undefined,
  params: Omit<TaskListParams, 'page' | 'limit'>,
) {
  return useQuery({
    // Under the same list prefix, so every task change refreshes it too.
    queryKey: queryKeys.tasks.list(workspaceId ?? '', { ...params, allPages: true }),
    queryFn: () => tasksApi.listAll(workspaceId as string, params),
    enabled: Boolean(workspaceId),
    placeholderData: keepPreviousData,
  });
}

/** My Tasks' nested rows: the parents on screen and every open subtask of theirs. */
export function useTaskFamilies(workspaceId: string | undefined, parentIds: string[]) {
  return useQuery({
    queryKey: queryKeys.tasks.families(workspaceId ?? '', parentIds),
    queryFn: () => tasksApi.families(workspaceId as string, parentIds),
    enabled: Boolean(workspaceId) && parentIds.length > 0,
    // Completing a task changes which parents are asked for; the rows stay meanwhile.
    placeholderData: keepPreviousData,
  });
}

/** Every subtask of one task, finished ones included. */
export function useTaskSubtasks(workspaceId: string | undefined, taskId: string, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.tasks.subtasks(workspaceId ?? '', taskId),
    queryFn: () => tasksApi.subtasks(workspaceId as string, taskId),
    enabled: Boolean(workspaceId) && enabled,
  });
}

export function useTaskDetail(workspaceId: string | undefined, taskId: string | null) {
  return useQuery({
    queryKey: queryKeys.tasks.detail(workspaceId ?? '', taskId ?? ''),
    queryFn: () => tasksApi.get(workspaceId as string, taskId as string),
    enabled: Boolean(workspaceId) && Boolean(taskId),
  });
}

/**
 * `announce: false` leaves the confirmation to the caller — for one that
 * wants its own toast, with an action, rather than two stacked.
 */
export function useCreateTask(
  workspaceId: string | undefined,
  { announce = true }: { announce?: boolean } = {},
) {
  return useMutation({
    /*
     * Stamped, so the broadcast of this tab's own write is recognised as its
     * own and not refetched for a second time (`SocketProvider`).
     */
    mutationFn: (payload: CreateTaskPayload) =>
      tasksApi.create(workspaceId as string, { correlationId: nextCorrelationId(), ...payload }),
    // The refresh is not awaited: a dialog closes when the task exists, not
    // once every list behind it has been read again.
    onSuccess: (task) => {
      void invalidateTasks(workspaceId as string);
      if (announce) toast.success(`Task "${task.title}" created`);
    },
    onError: (error) => reportError(error, 'Could not create the task.'),
  });
}

export function useUpdateTask(workspaceId: string | undefined) {
  return useMutation({
    mutationFn: ({ taskId, payload }: { taskId: string; payload: UpdateTaskPayload }) =>
      tasksApi.update(workspaceId as string, taskId, {
        correlationId: nextCorrelationId(),
        ...payload,
      }),
    onSuccess: (task) => {
      /*
       * The open panel shows the answer at once: the response is the task as
       * it now is, and the panel's detail is that plus its relations. The
       * refresh after it — not awaited — brings the lists and rollups along.
       */
      queryClient.setQueryData<TaskDetail>(
        queryKeys.tasks.detail(workspaceId as string, task.id),
        (detail) => (detail ? { ...detail, ...task } : detail),
      );
      void invalidateTasks(workspaceId as string);
    },
    onError: (error) => reportError(error, 'Could not update the task.'),
  });
}

export function useArchiveTask(workspaceId: string | undefined) {
  return useMutation({
    mutationFn: ({ taskId, archived }: { taskId: string; archived: boolean }) =>
      archived
        ? tasksApi.restore(workspaceId as string, taskId)
        : tasksApi.archive(workspaceId as string, taskId),
    onSuccess: async (task) => {
      await invalidateTasks(workspaceId as string);
      toast.success(task.archivedAt ? `"${task.title}" archived` : `"${task.title}" restored`);
    },
    onError: (error) => reportError(error, 'Could not change the task.'),
  });
}

/**
 * A row menu's "Delete task". The task route's delete is an archive —
 * reversible, and it takes the task's subtasks with it — so it is announced
 * with an Undo rather than asked about first, as Asana deletes.
 */
export function useDeleteTask(workspaceId: string | undefined) {
  return useMutation({
    mutationFn: (taskId: string) => tasksApi.archive(workspaceId as string, taskId),
    onSuccess: async (task) => {
      await invalidateTasks(workspaceId as string);
      toast.success(`"${task.title}" deleted`, {
        action: {
          label: 'Undo',
          onClick: () =>
            void tasksApi.restore(workspaceId as string, task.id).then(
              async (restored) => {
                await invalidateTasks(workspaceId as string);
                toast.success(`"${restored.title}" restored`);
              },
              (error: unknown) => reportError(error, 'Could not restore the task.'),
            ),
        },
      });
    },
    onError: (error) => reportError(error, 'Could not delete the task.'),
  });
}

/**
 * Moves a task without an optimistic board update.
 *
 * Used by the detail dialog's Section control, where there is no drag to keep
 * in sync — a plain invalidate is simpler and cannot desync the board.
 */
export function useMoveTaskToSection(workspaceId: string | undefined) {
  return useMutation({
    mutationFn: ({ taskId, payload }: { taskId: string; payload: MoveTaskPayload }) =>
      tasksApi.move(workspaceId as string, taskId, payload),
    onSuccess: async (task) => {
      await invalidateTasks(workspaceId as string);
      await queryClient.invalidateQueries({
        queryKey: queryKeys.tasks.detail(workspaceId as string, task.id),
      });
    },
    onError: (error) => reportError(error, 'Could not move the task.'),
  });
}

/**
 * Everything a change to a task's projects touches: the task, every task list,
 * every project's rows and rollups. Broad on purpose — the task now appears on
 * a different set of boards, and which ones were open is not known here.
 */
async function invalidateMemberships(workspaceId: string, taskId: string) {
  // `invalidateTasks` covers the task, every task list, and every project's
  // rows and counts in this workspace.
  await Promise.all([
    invalidateTasks(workspaceId),
    queryClient.invalidateQueries({ queryKey: queryKeys.tasks.detail(workspaceId, taskId) }),
  ]);
}

/** Multi-homing: add the task to another project, in a section there. */
export function useAddTaskToProject(workspaceId: string | undefined) {
  return useMutation({
    mutationFn: ({
      taskId,
      projectId,
      sectionId,
    }: {
      taskId: string;
      projectId: string;
      sectionId?: string | null;
    }) =>
      tasksApi.addToProject(workspaceId as string, taskId, {
        projectId,
        ...(sectionId !== undefined ? { sectionId } : {}),
      }),
    onSuccess: (_, { taskId }) => invalidateMemberships(workspaceId as string, taskId),
    onError: (error) => reportError(error, 'Could not add the task to that project.'),
  });
}

/** The task's section in one of its other projects. */
export function useSetTaskProjectSection(workspaceId: string | undefined) {
  return useMutation({
    mutationFn: ({
      taskId,
      projectId,
      sectionId,
    }: {
      taskId: string;
      projectId: string;
      sectionId: string | null;
    }) => tasksApi.setProjectSection(workspaceId as string, taskId, projectId, sectionId),
    onSuccess: (_, { taskId }) => invalidateMemberships(workspaceId as string, taskId),
    onError: (error) => reportError(error, 'Could not move the task.'),
  });
}

/** Takes the task out of one project; leaving its home promotes another. */
export function useRemoveTaskFromProject(workspaceId: string | undefined) {
  return useMutation({
    mutationFn: ({ taskId, projectId }: { taskId: string; projectId: string }) =>
      tasksApi.removeFromProject(workspaceId as string, taskId, projectId),
    onSuccess: (_, { taskId }) => invalidateMemberships(workspaceId as string, taskId),
    onError: (error) => reportError(error, 'Could not remove the task from that project.'),
  });
}

/** Groups board tasks by section id, preserving each column's order. */
export function groupTasksBySection(tasks: Task[], sectionIds: string[]): TaskGroups {
  const groups: TaskGroups = Object.fromEntries(sectionIds.map((id) => [id, [] as Task[]]));

  for (const task of tasks) {
    if (task.sectionId && task.sectionId in groups) {
      (groups[task.sectionId] as Task[]).push(task);
    }
  }

  for (const list of Object.values(groups)) {
    list.sort((a, b) => a.position - b.position);
  }

  return groups;
}
