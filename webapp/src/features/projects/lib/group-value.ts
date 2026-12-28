import {
  CustomFieldType,
  SystemField,
  TICKET_PRIORITIES,
  TICKET_PRIORITY_DISPLAY,
  TICKET_STATUSES,
  TICKET_STATUS_DISPLAY,
  parseCustomFieldRef,
} from '@coretask/contracts';
import type { ProjectFieldMetadata, UpdateWorkItemPayload, ViewSettings } from '@coretask/types';

import { listedState } from '@/features/work-items/lib/state-choices';
import { isTicketRow, type WorkItemRow } from '@/features/work-items/lib/work-item-row';

import { dropDueDate, dueDatePayload } from './due-buckets';
import type { RowGroup } from './group-rows';

/**
 * Whether dragging within a group may reorder rows.
 *
 * Only while nothing else decides the order: a sort owns it, and a grouping
 * other than by section has no position to write to. Dragging *between*
 * groups stays on, because that means "give it this value", which is a
 * different act from reordering.
 */
export function isManualOrder(settings: Pick<ViewSettings, 'sorts' | 'groupBy'>): boolean {
  return (
    settings.sorts.length === 0 && (settings.groupBy ?? SystemField.SECTION) === SystemField.SECTION
  );
}

/** What a ticket can hold, which no definition changes. */
const TICKET_STATES: Record<'status' | 'priority', { id: string; name: string }[]> = {
  status: TICKET_STATUSES.map((id) => ({ id, name: TICKET_STATUS_DISPLAY[id].name })),
  priority: TICKET_PRIORITIES.map((id) => ({ id, name: TICKET_PRIORITY_DISPLAY[id].name })),
};

export type GroupValueChange =
  | { kind: 'move'; sectionId: string | null }
  | { kind: 'update'; payload: UpdateWorkItemPayload }
  | { kind: 'field'; fieldId: string; payload: Record<string, unknown> }
  | { kind: 'refused'; reason: string };

/**
 * What dropping a row into a group means.
 *
 * A section group is a move, as it always was. Any other group stands for a
 * value, and landing there sets it: status, priority, assignee, due date, or
 * the custom field the view groups by. A ticket holds no custom-field values, so a drop
 * that would set one is refused with a reason the toast can show.
 *
 * A status or priority heading stands for the listed one, which is what a task
 * saves. A ticket under the same heading saves its own value of that name.
 */
export function groupValueChange(
  groupBy: string | null,
  group: RowGroup,
  row: WorkItemRow,
  metadata: ProjectFieldMetadata | undefined,
  now: Date = new Date(),
): GroupValueChange | null {
  if (!groupBy || groupBy === SystemField.SECTION) {
    return group.kind === 'section' ? { kind: 'move', sectionId: group.key } : null;
  }

  const customId = parseCustomFieldRef(groupBy);
  if (customId) {
    if (isTicketRow(row)) {
      return { kind: 'refused', reason: 'Tickets do not hold custom field values.' };
    }
    const field = metadata?.customFields.find((entry) => entry.id === customId);
    if (field?.type === CustomFieldType.PEOPLE) {
      return {
        kind: 'field',
        fieldId: customId,
        payload: { userIds: group.key ? [group.key] : [] },
      };
    }
    return {
      kind: 'field',
      fieldId: customId,
      payload: { optionIds: group.key ? [group.key] : [] },
    };
  }

  switch (groupBy) {
    case SystemField.STATUS:
      if (!group.key) return { kind: 'refused', reason: 'A row always has a status.' };
      if (isTicketRow(row)) return ticketStateChange('status', group.key, group.name);
      return { kind: 'update', payload: { statusId: group.key } };
    case SystemField.PRIORITY:
      if (!group.key) return { kind: 'refused', reason: 'A row always has a priority.' };
      if (isTicketRow(row)) return ticketStateChange('priority', group.key, group.name);
      return { kind: 'update', payload: { priorityId: group.key } };
    case SystemField.ASSIGNEE:
      return { kind: 'update', payload: { assigneeIds: group.key ? [group.key] : [] } };
    case SystemField.CREATED_BY:
      return { kind: 'refused', reason: 'Who created a task cannot be changed.' };
    case SystemField.DUE_DATE: {
      // Today, tomorrow, Friday, next Monday — or no date at all.
      const target = dropDueDate(group.key, now);
      if (!target.ok) return { kind: 'refused', reason: target.reason };
      return { kind: 'update', payload: dueDatePayload(row, target.dueDate) };
    }
    default:
      return null;
  }
}

function ticketStateChange(
  field: keyof typeof TICKET_STATES,
  id: string,
  name: string,
): GroupValueChange {
  const own = listedState(TICKET_STATES[field], { id, name });
  if (!own) return { kind: 'refused', reason: `Tickets have no “${name}” ${field}.` };

  return {
    kind: 'update',
    payload: field === 'status' ? { statusId: own.id } : { priorityId: own.id },
  };
}
