import {
  CustomFieldAccess,
  CustomFieldMemberLevel,
  FieldValueEditing,
  ProjectMemberRole,
  WorkspaceRole,
} from '@coretask/contracts';

import { fieldChangeLevel, mayEditValues, valueEditingReason } from './field-permissions';

describe('fieldChangeLevel', () => {
  it('lets any workspace manager change an open field, as before', () => {
    expect(fieldChangeLevel(CustomFieldAccess.MANAGERS, WorkspaceRole.MANAGER, null)).toBe(
      CustomFieldMemberLevel.ADMIN,
    );
    expect(fieldChangeLevel(CustomFieldAccess.MANAGERS, WorkspaceRole.MEMBER, null)).toBeNull();
  });

  it('lets only its members change a restricted field, by level', () => {
    expect(fieldChangeLevel(CustomFieldAccess.MEMBERS, WorkspaceRole.MANAGER, null)).toBeNull();
    expect(
      fieldChangeLevel(
        CustomFieldAccess.MEMBERS,
        WorkspaceRole.MEMBER,
        CustomFieldMemberLevel.EDITOR,
      ),
    ).toBe(CustomFieldMemberLevel.EDITOR);
    expect(
      fieldChangeLevel(
        CustomFieldAccess.MEMBERS,
        WorkspaceRole.MEMBER,
        CustomFieldMemberLevel.ADMIN,
      ),
    ).toBe(CustomFieldMemberLevel.ADMIN);
  });

  it.each([WorkspaceRole.ADMIN, WorkspaceRole.SUPER_ADMIN, WorkspaceRole.OWNER])(
    'lets a workspace %s change any field',
    (role) => {
      expect(fieldChangeLevel(CustomFieldAccess.MEMBERS, role, null)).toBe(
        CustomFieldMemberLevel.ADMIN,
      );
    },
  );
});

describe('mayEditValues', () => {
  it('lets anyone who may edit the task set an open field', () => {
    expect(
      mayEditValues(FieldValueEditing.EDITORS, WorkspaceRole.MEMBER, ProjectMemberRole.EDITOR),
    ).toBe(true);
    expect(
      mayEditValues(FieldValueEditing.EDITORS, WorkspaceRole.MEMBER, ProjectMemberRole.VIEWER),
    ).toBe(false);
  });

  it('lets only project admins, and workspace admins, set a restricted field', () => {
    expect(
      mayEditValues(FieldValueEditing.ADMINS, WorkspaceRole.MEMBER, ProjectMemberRole.EDITOR),
    ).toBe(false);
    expect(mayEditValues(FieldValueEditing.ADMINS, WorkspaceRole.MANAGER, null)).toBe(false);
    expect(
      mayEditValues(FieldValueEditing.ADMINS, WorkspaceRole.MEMBER, ProjectMemberRole.ADMIN),
    ).toBe(true);
    expect(mayEditValues(FieldValueEditing.ADMINS, WorkspaceRole.ADMIN, null)).toBe(true);
  });

  it('says who may, in words', () => {
    expect(valueEditingReason('Stage', FieldValueEditing.ADMINS)).toBe(
      'Only this project’s admins can change “Stage”.',
    );
  });
});
