import type { FieldValueEditing } from '@coretask/contracts';
import type { SetCustomFieldAccessPayload } from '@coretask/types';
import { useMutation, useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';

import { ApiError } from '@/lib/api/api-error';
import { queryClient, queryKeys } from '@/lib/api/query-client';

import { customFieldsApi } from '../api/project-views.api';

function reportError(error: unknown, fallback: string) {
  toast.error(error instanceof ApiError ? error.message : fallback);
}

const accessKey = (workspaceId: string | undefined, fieldId: string | undefined) => [
  'custom-field-access',
  workspaceId ?? '',
  fieldId ?? '',
];

/** Who may change a field itself. */
export function useFieldAccess(workspaceId: string | undefined, fieldId: string | undefined) {
  return useQuery({
    queryKey: accessKey(workspaceId, fieldId),
    queryFn: () => customFieldsApi.access(workspaceId as string, fieldId as string),
    enabled: Boolean(workspaceId && fieldId),
  });
}

/**
 * What a change of access or value editing reaches: the dialog's own read, and
 * the metadata every cell reads its permissions from.
 */
async function refresh(workspaceId: string, projectId: string, fieldId: string) {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: accessKey(workspaceId, fieldId) }),
    queryClient.invalidateQueries({ queryKey: queryKeys.projectViews.all(workspaceId, projectId) }),
  ]);
}

export function useSetFieldAccess(
  workspaceId: string | undefined,
  projectId: string,
  fieldId: string | undefined,
) {
  return useMutation({
    mutationFn: (payload: SetCustomFieldAccessPayload) =>
      customFieldsApi.setAccess(workspaceId as string, fieldId as string, payload),
    onSuccess: async () => {
      await refresh(workspaceId as string, projectId, fieldId as string);
      toast.success('Field access saved.');
    },
    onError: (error) => reportError(error, 'Could not change who can change this field.'),
  });
}

/** Who may set the field's values on this project's tasks. */
export function useSetValueEditing(
  workspaceId: string | undefined,
  projectId: string,
  fieldId: string | undefined,
) {
  return useMutation({
    mutationFn: (valueEditing: FieldValueEditing) =>
      customFieldsApi.update(workspaceId as string, projectId, fieldId as string, { valueEditing }),
    onSuccess: async () => {
      await refresh(workspaceId as string, projectId, fieldId as string);
      toast.success('Saved who can edit its values here.');
    },
    onError: (error) => reportError(error, 'Could not change who can edit its values.'),
  });
}
