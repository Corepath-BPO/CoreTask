import { ApiRoutes, MY_TASKS_FAMILIES_MAX, PAGINATION_MAX_LIMIT } from '@coretask/contracts';
import type {
  AddTaskToProjectPayload,
  CreateTaskPayload,
  MoveTaskPayload,
  MyTaskFamilies,
  Task,
  TaskDetail,
  TaskListMeta,
  UpdateTaskPayload,
} from '@coretask/types';

import { apiClient } from '@/lib/api/client';

export interface TaskListParams {
  page?: number;
  limit?: number;
  projectId?: string;
  sectionId?: string;
  /** `me` resolves to the caller server-side. */
  assigneeId?: string;
  status?: string[];
  priority?: string[];
  search?: string;
  dueBefore?: string;
  dueAfter?: string;
  includeArchived?: boolean;
  includeSubtasks?: boolean;
  /** Only tasks of this kind — the Overview's milestones. */
  kind?: string;
}

/** The most `listAll` gathers; past it, a view says how many it left out. */
export const ALL_PAGES_CAP = 1000;
const PAGES_AT_ONCE = 3;

export const tasksApi = {
  list: (
    workspaceId: string,
    params: TaskListParams = {},
  ): Promise<{ items: Task[]; meta: TaskListMeta }> =>
    apiClient.getPaginated<Task, TaskListMeta>(ApiRoutes.tasks.list(workspaceId), {
      params,
      // Arrays go out as repeated keys (`?status=A&status=B`) rather than
      // axios's default bracket notation, which the API does not parse.
      paramsSerializer: { indexes: null },
    }),

  /**
   * Every page of a filter, up to `ALL_PAGES_CAP` tasks, with the first page's
   * meta (its summary covers the whole filter). For a view that shows all of a
   * filter at once: one page stops at the API's limit, and My Tasks dropped
   * whatever came after the hundredth task without a word.
   */
  listAll: async (
    workspaceId: string,
    params: Omit<TaskListParams, 'page' | 'limit'> = {},
  ): Promise<{ items: Task[]; meta: TaskListMeta }> => {
    const page = (number: number) =>
      tasksApi.list(workspaceId, { ...params, page: number, limit: PAGINATION_MAX_LIMIT });
    const first = await page(1);
    const last = Math.min(first.meta.totalPages, ALL_PAGES_CAP / PAGINATION_MAX_LIMIT);
    const items = [...first.items];
    // A few at a time: each request counts against the per-minute rate limit.
    for (let start = 2; start <= last; start += PAGES_AT_ONCE) {
      const numbers = Array.from(
        { length: Math.min(PAGES_AT_ONCE, last - start + 1) },
        (_, offset) => start + offset,
      );
      for (const result of await Promise.all(numbers.map(page))) items.push(...result.items);
    }
    return { items, meta: first.meta };
  },

  get: (workspaceId: string, taskId: string): Promise<TaskDetail> =>
    apiClient.get<TaskDetail>(ApiRoutes.tasks.detail(workspaceId, taskId)),

  /** Every subtask of one task, finished ones included. */
  subtasks: (workspaceId: string, taskId: string): Promise<Task[]> =>
    apiClient.get<Task[]>(ApiRoutes.tasks.subtasks(workspaceId, taskId)),

  /** Parents with their open subtasks, however many parents are asked for. */
  families: async (workspaceId: string, parentIds: string[]): Promise<MyTaskFamilies> => {
    const families: MyTaskFamilies = { parents: [], subtasks: [] };
    for (let start = 0; start < parentIds.length; start += MY_TASKS_FAMILIES_MAX) {
      const some = await apiClient.get<MyTaskFamilies>(ApiRoutes.myTaskFamilies(workspaceId), {
        params: { parentId: parentIds.slice(start, start + MY_TASKS_FAMILIES_MAX) },
        paramsSerializer: { indexes: null },
      });
      families.parents.push(...some.parents);
      families.subtasks.push(...some.subtasks);
    }
    return families;
  },

  create: (workspaceId: string, payload: CreateTaskPayload): Promise<Task> =>
    apiClient.post<Task>(ApiRoutes.tasks.create(workspaceId), payload),

  update: (workspaceId: string, taskId: string, payload: UpdateTaskPayload): Promise<Task> =>
    apiClient.patch<Task>(ApiRoutes.tasks.update(workspaceId, taskId), payload),

  move: (workspaceId: string, taskId: string, payload: MoveTaskPayload): Promise<Task> =>
    apiClient.patch<Task>(ApiRoutes.tasks.move(workspaceId, taskId), payload),

  archive: (workspaceId: string, taskId: string): Promise<Task> =>
    apiClient.delete<Task>(ApiRoutes.tasks.archive(workspaceId, taskId)),

  restore: (workspaceId: string, taskId: string): Promise<Task> =>
    apiClient.post<Task>(ApiRoutes.tasks.restore(workspaceId, taskId)),

  /** Multi-homing: another project the task is in. */
  addToProject: (
    workspaceId: string,
    taskId: string,
    payload: AddTaskToProjectPayload,
  ): Promise<TaskDetail> =>
    apiClient.post<TaskDetail>(ApiRoutes.tasks.projects(workspaceId, taskId), payload),

  setProjectSection: (
    workspaceId: string,
    taskId: string,
    projectId: string,
    sectionId: string | null,
  ): Promise<TaskDetail> =>
    apiClient.patch<TaskDetail>(ApiRoutes.tasks.project(workspaceId, taskId, projectId), {
      sectionId,
    }),

  /** Null when the caller can no longer see the task afterwards. */
  removeFromProject: (
    workspaceId: string,
    taskId: string,
    projectId: string,
  ): Promise<TaskDetail | null> =>
    apiClient.delete<TaskDetail | null>(ApiRoutes.tasks.project(workspaceId, taskId, projectId)),
};
