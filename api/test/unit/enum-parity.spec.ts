import {
  ACTIVITY_ACTIONS,
  ACTIVITY_ENTITIES,
  APPROVAL_STATUSES,
  ATTACHMENT_STATUSES,
  AUTOMATION_BRANCH_TYPE_VALUES,
  AUTOMATION_RULE_NAME_MODE_VALUES,
  CONDITION_GROUP_OPERATOR_VALUES,
  CREATABLE_WORK_ITEM_TYPES,
  AUTOMATION_EXECUTION_STATUSES,
  AUTOMATION_NODE_TYPES,
  AUTOMATION_RULE_STATUSES,
  CUSTOM_FIELD_TYPES,
  CUSTOM_FIELD_ACCESSES,
  CUSTOM_FIELD_MEMBER_LEVELS,
  FIELD_VALUE_EDITINGS,
  GOAL_PROGRESS_SOURCES,
  GOAL_STATUSES,
  IMPORT_RUN_STATUSES,
  ASANA_WRITE_BACK_KINDS,
  ASANA_WRITE_BACK_STATUSES,
  IMPORT_SOURCES,
  IDENTITY_PROVIDERS,
  MY_TASKS_BUCKETS,
  NOTIFICATION_TYPES,
  PROJECT_MEMBER_ROLES,
  PROJECT_VIEW_SCOPES,
  PROJECT_VIEW_TYPES,
  PROJECT_STATUSES,
  PROJECT_STATUS_VALUES,
  PROJECT_VISIBILITIES,
  SIGN_IN_METHODS,
  STATUS_CATEGORIES,
  TASK_KINDS,
  TASK_PRIORITIES,
  TASK_STATUSES,
  TICKET_PRIORITIES,
  TICKET_SEVERITIES,
  TICKET_STATUSES,
  TICKET_TYPES,
  WEBHOOK_DELIVERY_STATUSES,
  WORKSPACE_ROLES,
  OAUTH_APP_POLICIES,
} from '@coretask/contracts';
import { $Enums } from '@prisma/client';

/**
 * `@coretask/contracts` cannot import Prisma — the web client consumes it — so
 * the enums are declared twice. This test is the guard rail: a value added to
 * the schema but not to the shared package fails the API suite instead of
 * silently producing a value the client cannot render.
 */
describe('shared enums match the Prisma schema', () => {
  const cases: [keyof typeof $Enums, readonly string[]][] = [
    ['WorkspaceRole', WORKSPACE_ROLES],
    ['ProjectStatus', PROJECT_STATUSES],
    ['ProjectStatusValue', PROJECT_STATUS_VALUES],
    ['ProjectVisibility', PROJECT_VISIBILITIES],
    ['ProjectMemberRole', PROJECT_MEMBER_ROLES],
    ['TaskPriority', TASK_PRIORITIES],
    ['TaskStatus', TASK_STATUSES],
    ['TaskKind', TASK_KINDS],
    ['ApprovalStatus', APPROVAL_STATUSES],
    ['TicketType', TICKET_TYPES],
    ['TicketPriority', TICKET_PRIORITIES],
    ['TicketSeverity', TICKET_SEVERITIES],
    ['TicketStatus', TICKET_STATUSES],
    ['NotificationType', NOTIFICATION_TYPES],
    ['ActivityAction', ACTIVITY_ACTIONS],
    ['ActivityEntity', ACTIVITY_ENTITIES],
    ['AttachmentStatus', ATTACHMENT_STATUSES],
    ['StatusCategory', STATUS_CATEGORIES],
    ['AutomationRuleStatus', AUTOMATION_RULE_STATUSES],
    ['AutomationNodeType', AUTOMATION_NODE_TYPES],
    ['AutomationExecutionStatus', AUTOMATION_EXECUTION_STATUSES],
    ['CustomFieldType', CUSTOM_FIELD_TYPES],
    ['CustomFieldAccess', CUSTOM_FIELD_ACCESSES],
    ['CustomFieldMemberLevel', CUSTOM_FIELD_MEMBER_LEVELS],
    ['FieldValueEditing', FIELD_VALUE_EDITINGS],
    ['ProjectViewType', PROJECT_VIEW_TYPES],
    ['ProjectViewScope', PROJECT_VIEW_SCOPES],
    ['CreatableWorkItemType', CREATABLE_WORK_ITEM_TYPES],
    ['AutomationRuleNameMode', AUTOMATION_RULE_NAME_MODE_VALUES],
    ['AutomationBranchType', AUTOMATION_BRANCH_TYPE_VALUES],
    ['ConditionGroupOperator', CONDITION_GROUP_OPERATOR_VALUES],
    ['WebhookDeliveryStatus', WEBHOOK_DELIVERY_STATUSES],
    ['MyTasksBucket', MY_TASKS_BUCKETS],
    ['GoalStatus', GOAL_STATUSES],
    ['GoalProgressSource', GOAL_PROGRESS_SOURCES],
    ['OAuthAppPolicy', OAUTH_APP_POLICIES],
    ['IdentityProvider', IDENTITY_PROVIDERS],
    ['SignInMethod', SIGN_IN_METHODS],
    ['ImportSource', IMPORT_SOURCES],
    ['ImportRunStatus', IMPORT_RUN_STATUSES],
    ['AsanaWriteBackKind', ASANA_WRITE_BACK_KINDS],
    ['AsanaWriteBackStatus', ASANA_WRITE_BACK_STATUSES],
  ];

  it.each(cases)('%s has identical members on both sides', (name, shared) => {
    const prismaEnum = $Enums[name] as unknown as Record<string, string>;
    expect([...shared].sort()).toEqual(Object.values(prismaEnum).sort());
  });

  /*
   * The list above is written by hand, so on its own it only catches a new
   * *value* on an enum it already knows about — a whole new enum would simply
   * not be checked. This closes that: every enum Prisma generates must appear
   * above, so adding one to the schema and forgetting the shared package fails
   * here rather than at the point some client cannot render it.
   */
  it('covers every enum in the schema, so a new one cannot slip past', () => {
    expect(cases.map(([name]) => name).sort()).toEqual(Object.keys($Enums).sort());
  });
});
