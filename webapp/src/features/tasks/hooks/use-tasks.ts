import type { CreateTaskPayload, MoveTaskPayload, Task, UpdateTaskPayload } from '@coretask/types';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';

import { ApiError } from '@/lib/api/api-error';
import { queryClient, queryKeys } from '@/lib/api/query-client';

import { tasksApi, type TaskListParams } from '../api/tasks.api';
import type { TaskGroups } from '../lib/resolve-task-drop';

function reportError(error: unknown, fallback: string) {
  toast.error(error instanceof ApiError ? error.message : fallback);
}

/** Invalidates every task query for a workspace, plus project task counts. */
async function invalidateTasks(workspaceId: string) {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.tasks.all(workspaceId) }),
    // Project cards and the board header show task rollups.
    queryClient.invalidateQueries({ queryKey: queryKeys.projects.all(workspaceId) }),
  ]);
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
    mutationFn: (payload: CreateTaskPayload) => tasksApi.create(workspaceId as string, payload),
    onSuccess: async (task) => {
      await invalidateTasks(workspaceId as string);
      if (announce) toast.success(`Task "${task.title}" created`);
    },
    onError: (error) => reportError(error, 'Could not create the task.'),
  });
}

export function useUpdateTask(workspaceId: string | undefined) {
  return useMutation({
    mutationFn: ({ taskId, payload }: { taskId: string; payload: UpdateTaskPayload }) =>
      tasksApi.update(workspaceId as string, taskId, payload),
    onSuccess: async () => {
      await invalidateTasks(workspaceId as string);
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
  await Promise.all([
    invalidateTasks(workspaceId),
    queryClient.invalidateQueries({ queryKey: queryKeys.tasks.detail(workspaceId, taskId) }),
    queryClient.invalidateQueries({ queryKey: ['work-items'] }),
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
