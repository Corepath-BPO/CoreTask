import type {
  CustomFieldAccess,
  CustomFieldMemberLevel,
  CustomFieldType,
  FieldValueEditing,
  FilterOperator,
  ProjectViewScope,
  ProjectViewType,
  RowDensity,
  SortDirection,
} from '@coretask/contracts';

import type { TagRef } from './tags.js';
import type { UserRef } from './work-items.js';

export interface ViewFilterCondition {
  field: string;
  operator: FilterOperator;
  value?: string | number | boolean | string[] | null;
}

export interface ViewFilterGroup {
  combinator: 'AND';
  conditions: ViewFilterCondition[];
}

export interface ViewSort {
  field: string;
  direction: SortDirection;
}

export interface ViewColumn {
  field: string;
  width?: number;
  isPinned?: boolean;
}

/** Everything a saved view remembers about how it looks. */
export interface ViewSettings {
  /** Ordered — position in this array is the column order. */
  columns: ViewColumn[];
  filters: ViewFilterGroup;
  sorts: ViewSort[];
  groupBy: string | null;
  /** Groups in the field's own order, or reversed. Sections keep theirs. */
  groupOrder?: SortDirection;
  density: RowDensity;
  cardFields?: string[];
  showCompleted: boolean;
}

export interface ProjectView {
  id: string;
  projectId: string;
  name: string;
  type: ProjectViewType;
  scope: ProjectViewScope;
  /** Set only for personal views. */
  ownerUserId: string | null;
  isDefault: boolean;
  isFavorite: boolean;
  position: number;
  settings: ViewSettings;
  createdAt: string;
  updatedAt: string;
}

export interface CreateProjectViewPayload {
  name: string;
  type: ProjectViewType;
  scope?: ProjectViewScope;
  settings?: Partial<ViewSettings>;
}

export interface UpdateProjectViewPayload {
  name?: string;
  settings?: Partial<ViewSettings>;
  isFavorite?: boolean;
  position?: number;
}

// ---------------------------------------------------------------------------
// Custom fields
// ---------------------------------------------------------------------------

export interface CustomFieldOption {
  id: string;
  label: string;
  colorToken: string;
  customColor: string | null;
  position: number;
  isArchived: boolean;
}

export interface CustomField {
  id: string;
  projectId: string;
  name: string;
  description: string | null;
  type: CustomFieldType;
  isRequired: boolean;
  /** Asana's "notify task collaborators when this field changes". Per project. */
  notifyOnChange: boolean;
  /** Who may set its values on this project's tasks. Per project. */
  valueEditing: FieldValueEditing;
  /** Who may change the field itself: any workspace manager, or only its own members. */
  access: CustomFieldAccess;
  /** What the person who asked may do with it. Absent where nobody in particular asked. */
  permissions?: CustomFieldPermissions;
  isArchived: boolean;
  position: number;
  /**
   * Type-specific configuration, e.g. `{ textMode: 'LONG' }`.
   *
   * Always complete: the API fills in every default on write, so a reader never
   * has to know what a missing key used to mean.
   */
  settings: Record<string, unknown>;
  /**
   * Present only for select types. Archived options are included with
   * `isArchived: true`, so a cell still holding one can render its label;
   * pickers leave them out.
   */
  options: CustomFieldOption[];
  createdAt: string;
  updatedAt: string;
}

/** What one person may do with a field on one project. */
export interface CustomFieldPermissions {
  /** Set its values on this project's tasks. */
  editValues: boolean;
  /** Rename, describe, archive or delete it everywhere. */
  changeField: boolean;
  /** Its options and settings. */
  changeOptions: boolean;
  /** Who may change it. */
  changeAccess: boolean;
  /** Who may set its values here: the project's admins decide. */
  setValueEditing: boolean;
}

/** Removing a field from a project: leave it in the library, or delete it everywhere. */
export type RemoveFieldMode = 'detach' | 'delete';

export interface RemoveFieldResult {
  deleted: boolean;
  archived: boolean;
  /** How many projects it was removed from. */
  detachedProjects: number;
}

export interface UpdateFieldOptionPayload {
  label?: string;
  colorToken?: string;
  position?: number;
  /** Asana's "hide option": kept for the cells that hold it, gone from the picker. */
  isArchived?: boolean;
}

/**
 * One task's value for one field, in whichever shape the type uses.
 *
 * A discriminated union would be tidier, but the client renders these by
 * looking up the field definition anyway — and a union would mean a type guard
 * at every cell for no additional safety.
 */
/**
 * A value a task holds for a field none of its projects shows: Asana keeps a
 * field's value on a task that has moved on from the project it came from.
 * Read only, already in words.
 */
export interface TaskOtherFieldValue {
  field: { id: string; name: string; type: CustomFieldType };
  /** "High", "2026-09-12" (ISO, for the client to format), "Ada Lovelace". */
  label: string;
}

export interface TaskCustomFieldValue {
  customFieldId: string;
  text: string | null;
  number: number | null;
  date: string | null;
  checkbox: boolean | null;
  optionIds: string[];
  userIds: string[];
}

/** A task as the List view receives it: the task plus its field values. */
export interface TaskWithCustomFields {
  customFieldValues: TaskCustomFieldValue[];
}

export interface CreateCustomFieldPayload {
  name: string;
  type: CustomFieldType;
  description?: string;
  isRequired?: boolean;
  notifyOnChange?: boolean;
  settings?: Record<string, unknown>;
  options?: { label: string; colorToken?: string }[];
}

export interface UpdateCustomFieldPayload {
  name?: string;
  settings?: Record<string, unknown>;
  description?: string | null;
  isRequired?: boolean;
  notifyOnChange?: boolean;
  isArchived?: boolean;
  position?: number;
  /** Who may set its values on this project's tasks. A project admin's choice. */
  valueEditing?: FieldValueEditing;
}

/** Who may change a field itself, and the asker's part in it. */
export interface CustomFieldAccessDetail {
  fieldId: string;
  name: string;
  access: CustomFieldAccess;
  /** Its admins and editors; they count only while `access` is MEMBERS. */
  members: { user: UserRef; level: CustomFieldMemberLevel }[];
  canChangeAccess: boolean;
}

export interface SetCustomFieldAccessPayload {
  access: CustomFieldAccess;
  members: { userId: string; level: CustomFieldMemberLevel }[];
}

export interface SetCustomFieldValuePayload {
  text?: string | null;
  number?: number | null;
  date?: string | null;
  checkbox?: boolean | null;
  optionIds?: string[];
  userIds?: string[];
}

/**
 * One entry in the add-field picker's "field types" group.
 *
 * Only types the API implements end to end appear here. A type somebody can
 * choose whose cells cannot hold a value is worse than one they never see.
 */
export interface FieldTypeOption {
  type: CustomFieldType;
  label: string;
  description: string;
  hasOptions: boolean;
  /** Worked out rather than typed: no editor, no bulk edit, no rule, no import. */
  isComputed: boolean;
}

/** A built-in task property, and what the application can do with it. */
export interface SystemFieldOption {
  key: string;
  label: string;
  description: string;
  dataType: CustomFieldType;
  isSortable: boolean;
  isFilterable: boolean;
  isGroupable: boolean;
  isEditable: boolean;
  /** Already a column in the view being edited. */
  isInView: boolean;
}

/** A custom field the picker can offer, with where it already stands. */
export interface CatalogCustomField {
  id: string;
  name: string;
  description: string | null;
  type: CustomFieldType;
  optionPreview: { id: string; label: string; colorToken: string }[];
  usageCount: number;
  isInProject: boolean;
  isArchived: boolean;
  /** Already a column in the view being edited. */
  isInView: boolean;
}

/** Everything the add-field picker needs, in one response. */
export interface FieldCatalog {
  fieldTypes: FieldTypeOption[];
  systemFields: SystemFieldOption[];
  projectFields: CatalogCustomField[];
  libraryFields: CatalogCustomField[];
}

/** What the Fields menu and the filter builder need to render themselves. */
export interface ProjectFieldMetadata {
  customFields: CustomField[];
  statuses: { id: string; name: string; category: string; colorToken: string }[];
  priorities: { id: string; name: string; level: number; colorToken: string }[];
  sections: { id: string; name: string }[];
  /** Everyone in the workspace: filters, people fields and mentions. */
  members: UserRef[];
  /**
   * Who a task here may be assigned to: the project's members, and the
   * workspace's owner, who can be given work in any project.
   */
  assignees: UserRef[];
  /** The workspace's tags, for the Tags filter. */
  tags: TagRef[];
}
