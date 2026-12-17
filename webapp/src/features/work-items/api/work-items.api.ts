import type {
  BulkWorkItemPayload,
  BulkWorkItemResult,
  CreateWorkItemPayload,
  MoveWorkItemPayload,
  ProjectWorkItem,
  ProjectWorkItemPage,
  ProjectWorkItemQuery,
  ReplaceAssigneePayload,
  ReplaceAssigneeResult,
  UpdateWorkItemPayload,
} from '@coretask/types';
import { WORK_ITEM_PAGE_MAX } from '@coretask/validation';

import { apiClient } from '@/lib/api/client';

const base = (workspaceId: string, projectId: string) =>
  `/workspaces/${workspaceId}/projects/${projectId}/work-items`;

/**
 * `types` goes over the wire as one comma-separated parameter.
 *
 * Axios serialises an array as `types[]=…`, which strict validation rejects as
 * an unknown property — the trap the field catalog hit, kept from repeating by
 * building the query string here rather than in each caller.
 */
function toSearchParams(query: ProjectWorkItemQuery): Record<string, string> {
  const params: Record<string, string> = {};

  if (query.types?.length) params['types'] = query.types.join(',');
  if (query.sectionId !== undefined && query.sectionId !== null) {
    params['sectionId'] = query.sectionId;
  }
  if (query.search) params['search'] = query.search;
  if (query.includeArchived) params['includeArchived'] = 'true';
  if (query.limit !== undefined) params['limit'] = String(query.limit);
  if (query.cursor) params['cursor'] = query.cursor;

  // The view's settings, as JSON: both sides already agree on the shape, and
  // a bespoke encoding would be a second thing to keep in step. Sent only
  // when they say something, so a plain read keeps its plain key.
  if (query.filters?.length) params['filters'] = JSON.stringify(query.filters);
  if (query.sorts?.length) params['sorts'] = JSON.stringify(query.sorts);
  if (query.groupBy) params['groupBy'] = query.groupBy;
  if (query.showCompleted === false) params['showCompleted'] = 'false';

  return params;
}

/**
 * One client for a project's work items, used by List and Board alike.
 *
 * There is deliberately no `createFromList`/`createFromBoard` pair here either:
 * the two views calling different functions is how they came to behave
 * differently in the first place.
 */
export const workItemsApi = {
  /**
   * Every item that matches, however many pages that takes.
   *
   * The views draw the whole project — a column's count, a chart, a month —
   * so a first page alone is a wrong answer that looks like a right one. The
   * largest page the API gives, so most projects are still one request.
   *
   * A list that changes between two pages can send a row twice; the later copy
   * is the newer one, and wins.
   */
  listAll: async (
    workspaceId: string,
    projectId: string,
    query: Omit<ProjectWorkItemQuery, 'cursor' | 'limit'> = {},
  ): Promise<ProjectWorkItemPage> => {
    const items = new Map<string, ProjectWorkItem>();
    let cursor: string | null = null;

    do {
      const page: ProjectWorkItemPage = await apiClient.get<ProjectWorkItemPage>(
        base(workspaceId, projectId),
        { params: toSearchParams({ ...query, limit: WORK_ITEM_PAGE_MAX, cursor }) },
      );
      for (const item of page.items) items.set(item.id, item);
      // The same cursor again would ask the same question forever.
      cursor = page.nextCursor === cursor ? null : page.nextCursor;
    } while (cursor);

    return { items: [...items.values()], nextCursor: null };
  },

  get: (workspaceId: string, projectId: string, workItemId: string): Promise<ProjectWorkItem> =>
    apiClient.get<ProjectWorkItem>(`${base(workspaceId, projectId)}/${workItemId}`),

  create: (
    workspaceId: string,
    projectId: string,
    payload: CreateWorkItemPayload,
  ): Promise<ProjectWorkItem> =>
    apiClient.post<ProjectWorkItem>(base(workspaceId, projectId), payload),

  update: (
    workspaceId: string,
    projectId: string,
    workItemId: string,
    payload: UpdateWorkItemPayload,
  ): Promise<ProjectWorkItem> =>
    apiClient.patch<ProjectWorkItem>(`${base(workspaceId, projectId)}/${workItemId}`, payload),

  move: (
    workspaceId: string,
    projectId: string,
    workItemId: string,
    payload: MoveWorkItemPayload,
  ): Promise<ProjectWorkItem> =>
    apiClient.patch<ProjectWorkItem>(`${base(workspaceId, projectId)}/${workItemId}/move`, payload),

  /** One change for a whole selection — what the List's bulk bar sends. */
  bulk: (
    workspaceId: string,
    projectId: string,
    payload: BulkWorkItemPayload,
  ): Promise<BulkWorkItemResult> =>
    apiClient.post<BulkWorkItemResult>(`${base(workspaceId, projectId)}/bulk`, payload),

  /** Find and replace on the Assignee column: up to a hundred rows a call. */
  replaceAssignee: (
    workspaceId: string,
    projectId: string,
    payload: ReplaceAssigneePayload,
  ): Promise<ReplaceAssigneeResult> =>
    apiClient.post<ReplaceAssigneeResult>(
      `${base(workspaceId, projectId)}/replace-assignee`,
      payload,
    ),
};
