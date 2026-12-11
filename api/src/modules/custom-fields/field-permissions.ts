import {
  CustomFieldAccess,
  CustomFieldMemberLevel,
  FieldValueEditing,
  WorkspaceRole,
  canManageProject,
  effectiveWorkspaceRole,
  hasAtLeastRole,
  hasProjectAdminOverride,
  type ProjectMemberRole,
} from '@coretask/contracts';

/**
 * Asana's field access and permissions, as rules on their own.
 *
 * Two separate questions. Who may change a field itself — rename it, edit its
 * options, archive it, decide who else may — is the field's, wherever it is
 * used. Who may set its values on tasks is each project's. Workspace admins
 * may always do both.
 */

/** How far someone may change a field: everything, its options and settings, or nothing. */
export type FieldChangeLevel = CustomFieldMemberLevel | null;

export function fieldChangeLevel(
  access: CustomFieldAccess,
  role: WorkspaceRole,
  memberLevel: CustomFieldMemberLevel | null,
): FieldChangeLevel {
  if (hasProjectAdminOverride(role)) return CustomFieldMemberLevel.ADMIN;
  if (access === CustomFieldAccess.MANAGERS) {
    // As before field access existed: managing a project's data is a manager's.
    return hasAtLeastRole(role, WorkspaceRole.MANAGER) ? CustomFieldMemberLevel.ADMIN : null;
  }
  return memberLevel;
}

/**
 * Whether someone may set a field's values on a project's tasks. For
 * EDITORS, anyone who may edit the task; ADMINS, the project's admins and
 * workspace admins only.
 */
export function mayEditValues(
  valueEditing: FieldValueEditing,
  role: WorkspaceRole,
  projectRole: ProjectMemberRole | null,
): boolean {
  if (valueEditing === FieldValueEditing.ADMINS) return canManageProject(role, projectRole);
  return hasAtLeastRole(effectiveWorkspaceRole(role, projectRole), WorkspaceRole.MEMBER);
}

/** Who may set a field's values, in a sentence for a refusal or a tooltip. */
export function valueEditingReason(fieldName: string, valueEditing: FieldValueEditing): string {
  return valueEditing === FieldValueEditing.ADMINS
    ? `Only this project’s admins can change “${fieldName}”.`
    : `Only people who can edit this task can change “${fieldName}”.`;
}
