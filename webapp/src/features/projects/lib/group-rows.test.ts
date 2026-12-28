import { CustomFieldType, TaskPriority, TaskStatus, WorkItemType } from '@coretask/contracts';
import type { ProjectFieldMetadata, ProjectWorkItem } from '@coretask/types';
import { describe, expect, it } from 'vitest';

import {
  priorityOptions,
  stateChoices,
  statusOptions,
  taskPriorityRef,
  taskStatusRef,
} from '@/features/work-items/lib/state-choices';
import { toWorkItemRow } from '@/features/work-items/lib/work-item-row';

import { groupRows } from './group-rows';
import { groupValueChange, isManualOrder } from './group-value';

const item = (overrides: Partial<ProjectWorkItem> & { id: string }): ProjectWorkItem => ({
  type: WorkItemType.TASK,
  workspaceId: 'ws-1',
  projectId: 'p-1',
  sectionId: 's-1',
  parentId: null,
  title: overrides.id,
  description: null,
  position: 1,
  status: { id: 'st-todo', name: 'To do', colorToken: 'gray' },
  priority: null,
  assignees: [],
  startDate: null,
  startAt: null,
  dueDate: null,
  dueAt: null,
  completedAt: null,
  archivedAt: null,
  subtaskCount: 0,
  completedSubtaskCount: 0,
  commentCount: 0,
  attachmentCount: 0,
  customFieldValues: [],
  tags: [],
  details: {
    kind: 'TASK',
    taskKind: 'TASK',
    approvalStatus: null,
    estimatedMinutes: null,
    rawStatus: TaskStatus.TODO,
    rawPriority: TaskPriority.NONE,
  },
  createdById: 'u-1',
  createdBy: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
});

const metadata: ProjectFieldMetadata = {
  customFields: [
    {
      id: 'f-sev',
      projectId: 'p-1',
      name: 'Severity',
      description: null,
      type: CustomFieldType.SINGLE_SELECT,
      isRequired: false,
      notifyOnChange: false,
      valueEditing: 'EDITORS',
      access: 'MANAGERS',
      isArchived: false,
      position: 1,
      settings: {},
      options: [
        {
          id: 'o-low',
          label: 'Low',
          colorToken: 'blue',
          customColor: null,
          position: 1,
          isArchived: false,
        },
        {
          id: 'o-high',
          label: 'High',
          colorToken: 'red',
          customColor: null,
          position: 2,
          isArchived: false,
        },
        {
          id: 'o-old',
          label: 'Old',
          colorToken: 'gray',
          customColor: null,
          position: 3,
          isArchived: true,
        },
      ],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  ],
  statuses: [
    { id: 'st-todo', name: 'To do', category: 'TODO', colorToken: 'gray' },
    { id: 'st-doing', name: 'Doing', category: 'IN_PROGRESS', colorToken: 'blue' },
  ],
  priorities: [],
  tags: [],
  sections: [
    { id: 's-1', name: 'Backlog' },
    { id: 's-2', name: 'Done' },
  ],
  assignees: [],
  members: [
    { id: 'u-1', name: 'Ada', email: 'ada@x.dev', avatarUrl: null },
    { id: 'u-2', name: 'Grace', email: 'grace@x.dev', avatarUrl: null },
  ],
};

const rows = (...items: ProjectWorkItem[]) => items.map(toWorkItemRow);

describe('groupRows', () => {
  it('falls back to sections, every one of them, with orphans last', () => {
    const groups = groupRows(
      rows(item({ id: 'a' }), item({ id: 'b', sectionId: null })),
      null,
      metadata,
    );

    expect(groups.map((group) => group.name)).toEqual(['Backlog', 'Done', 'No section']);
    expect(groups.every((group) => group.kind === 'section')).toBe(true);
  });

  it('draws every status in the project’s order, empty or not, then the rest', () => {
    const groups = groupRows(
      rows(
        item({ id: 'a', status: { id: 'st-doing', name: 'Doing', colorToken: 'blue' } }),
        item({ id: 'k', status: { id: 'OPEN', name: 'Open', colorToken: 'gray' } }),
      ),
      'status',
      metadata,
    );

    expect(groups.map((group) => group.name)).toEqual(['To do', 'Doing', 'Open']);
    expect(groups[0]?.tasks).toHaveLength(0);
    // A ticket's own status is a heading too, not a dropped row.
    expect(groups[2]?.tasks.map((task) => task.id)).toEqual(['k']);
    expect(groups.every((group) => group.kind === 'value')).toBe(true);
  });

  it('groups by assignee with the unassigned last, named members first', () => {
    const groups = groupRows(
      rows(
        item({ id: 'g', assignees: [{ id: 'u-2', name: 'Grace', email: 'g', avatarUrl: null }] }),
        item({ id: 'a', assignees: [{ id: 'u-1', name: 'Ada', email: 'a', avatarUrl: null }] }),
        item({ id: 'n' }),
      ),
      'assigneeId',
      metadata,
    );

    expect(groups.map((group) => group.name)).toEqual(['Ada', 'Grace', 'Unassigned']);
    expect(groups[2]?.key).toBeNull();
  });

  it('reverses the groups when asked, the empty one still last', () => {
    const groups = groupRows(
      rows(
        item({ id: 'g', assignees: [{ id: 'u-2', name: 'Grace', email: 'g', avatarUrl: null }] }),
        item({ id: 'a', assignees: [{ id: 'u-1', name: 'Ada', email: 'a', avatarUrl: null }] }),
        item({ id: 'n' }),
      ),
      'assigneeId',
      metadata,
      undefined,
      'DESC',
    );

    expect(groups.map((group) => group.name)).toEqual(['Grace', 'Ada', 'Unassigned']);
  });

  it('groups by a single-select with every live option, then hidden ones in use, then none', () => {
    const value = (optionId: string) => [
      {
        fieldId: 'f-sev',
        textValue: null,
        numberValue: null,
        dateValue: null,
        booleanValue: null,
        optionIds: [optionId],
        userIds: [],
      },
    ];
    const groups = groupRows(
      rows(
        item({ id: 'h', customFieldValues: value('o-high') }),
        item({ id: 'o', customFieldValues: value('o-old') }),
        item({ id: 'n' }),
      ),
      'custom:f-sev',
      metadata,
    );

    expect(groups.map((group) => group.name)).toEqual([
      'Low',
      'High',
      'Old (hidden)',
      'No Severity',
    ]);
    expect(groups[0]?.tasks).toHaveLength(0);
    expect(groups[1]?.color?.colorToken).toBe('red');
    // Never a bare option id: the board's droppables share a context with card ids.
    expect(groups[1]?.id).toBe('custom:f-sev:o-high');
  });
});

/*
 * A task with a definition is handed out with its uuid, one without with the
 * enum's name. Both read "Done", so both belong under one heading.
 */
describe('a status or priority held two ways', () => {
  const listed: ProjectFieldMetadata = {
    ...metadata,
    statuses: [
      { id: 'st-todo', name: 'To Do', category: 'NOT_STARTED', colorToken: 'gray' },
      { id: 'st-active', name: 'In Progress', category: 'ACTIVE', colorToken: 'blue' },
      { id: 'st-done', name: 'Done', category: 'COMPLETED', colorToken: 'emerald' },
    ],
    priorities: [
      { id: 'pr-none', name: 'None', level: 0, colorToken: 'gray' },
      { id: 'pr-low', name: 'Low', level: 1, colorToken: 'blue' },
      { id: 'pr-high', name: 'High', level: 3, colorToken: 'orange' },
    ],
  };
  const status = (id: string, name: string) => ({ id, name, colorToken: 'gray' });
  const drawn = (groups: ReturnType<typeof groupRows>) =>
    groups.map((group) => [group.name, group.tasks.map((task) => task.id)]);

  const ticket = (id: string, overrides: Partial<ProjectWorkItem> = {}) =>
    item({
      id,
      type: WorkItemType.TICKET,
      details: {
        kind: 'TICKET',
        key: 'CORE-1',
        number: 1,
        ticketType: 'BUG',
        severity: 'MINOR',
        reporter: null,
        rawStatus: 'IN_PROGRESS',
        rawPriority: 'HIGH',
        resolvedAt: null,
        closedAt: null,
      } as ProjectWorkItem['details'],
      ...overrides,
    });

  it('draws one status group for the built-in value and the project’s own', () => {
    const groups = groupRows(
      rows(
        item({ id: 'built-in', status: status('DONE', 'Done') }),
        item({ id: 'linked', status: status('st-done', 'Done') }),
      ),
      'status',
      listed,
    );

    expect(drawn(groups)).toEqual([
      ['To Do', []],
      ['In Progress', []],
      ['Done', ['built-in', 'linked']],
    ]);
    // The project's own id and colour, which a drop there saves.
    expect(groups[2]).toMatchObject({ key: 'st-done', color: { colorToken: 'emerald' } });
  });

  it('draws one priority group for the built-in value and the workspace’s own', () => {
    const groups = groupRows(
      rows(
        item({ id: 'built-in', priority: status('HIGH', 'High') }),
        item({ id: 'linked', priority: status('pr-high', 'High') }),
        item({ id: 'unset', priority: status('NONE', 'None') }),
      ),
      'priority',
      listed,
    );

    expect(drawn(groups)).toEqual([
      ['None', ['unset']],
      ['Low', []],
      ['High', ['built-in', 'linked']],
    ]);
    expect(groups[2]?.key).toBe('pr-high');
  });

  it('files the workspace’s own under the copy a project made of it', () => {
    const groups = groupRows(
      rows(
        item({ id: 'before', status: status('ws-done', 'Done') }),
        item({ id: 'after', status: status('st-done', 'Done') }),
      ),
      'status',
      listed,
    );

    expect(drawn(groups).at(-1)).toEqual(['Done', ['before', 'after']]);
    expect(groups).toHaveLength(3);
  });

  it('keeps a renamed or a hidden one under the name its cell shows', () => {
    const renamed = {
      ...listed,
      statuses: listed.statuses.map((entry) =>
        entry.id === 'st-done' ? { ...entry, name: 'Shipped' } : entry,
      ),
    };
    const groups = groupRows(
      rows(
        item({ id: 'built-in', status: status('DONE', 'Done') }),
        item({ id: 'linked', status: status('st-done', 'Shipped') }),
        item({ id: 'hidden', status: status('st-legal', 'With legal') }),
        item({ id: 'hidden too', status: status('st-legal', 'With legal') }),
      ),
      'status',
      renamed,
    );

    expect(drawn(groups)).toEqual([
      ['To Do', []],
      ['In Progress', []],
      ['Shipped', ['linked']],
      ['Done', ['built-in']],
      ['With legal', ['hidden', 'hidden too']],
    ]);
  });

  it('puts every row under the entry its picker has chosen', () => {
    const held = rows(
      item({ id: 'a', status: status('DONE', 'Done'), priority: status('LOW', 'Low') }),
      item({ id: 'b', status: status('ws-done', 'done'), priority: status('pr-low', 'Low') }),
      item({ id: 'c', status: status('BLOCKED', 'Blocked'), priority: status('pr-x', 'Urgent') }),
    );
    const heading = (groupBy: string, id: string) =>
      groupRows(held, groupBy, listed).find((group) => group.tasks.some((task) => task.id === id));

    for (const row of held) {
      expect(heading('status', row.id)?.key).toBe(
        stateChoices(statusOptions(listed), taskStatusRef(row)).value,
      );
      expect(heading('priority', row.id)?.key).toBe(
        stateChoices(priorityOptions(listed), taskPriorityRef(row)).value,
      );
    }
  });

  it('keeps a ticket beside the tasks of the same name, and saves its own value', () => {
    const row = ticket('k', {
      status: status('IN_PROGRESS', 'In progress'),
      priority: status('HIGH', 'High'),
    });
    const byStatus = groupRows(rows(row), 'status', listed);
    const byPriority = groupRows(rows(row), 'priority', listed);

    expect(drawn(byStatus)[1]).toEqual(['In Progress', ['k']]);
    expect(byStatus).toHaveLength(3);
    expect(drawn(byPriority)[2]).toEqual(['High', ['k']]);

    // A ticket holds an enum, never a definition, whatever the heading's id is.
    const dropped = rows(row)[0]!;
    expect(groupValueChange('status', byStatus[1]!, dropped, listed)).toEqual({
      kind: 'update',
      payload: { statusId: 'IN_PROGRESS' },
    });
    expect(groupValueChange('priority', byPriority[1]!, dropped, listed)).toEqual({
      kind: 'update',
      payload: { priorityId: 'LOW' },
    });
    expect(groupValueChange('status', byStatus[2]!, dropped, listed)).toEqual({
      kind: 'refused',
      reason: 'Tickets have no “Done” status.',
    });
  });
});

describe('groupValueChange', () => {
  const task = rows(item({ id: 't' }))[0]!;
  const ticket = rows(
    item({
      id: 'k',
      type: WorkItemType.TICKET,
      details: {
        kind: 'TICKET',
        key: 'CORE-1',
        number: 1,
        ticketType: 'BUG',
        severity: 'MINOR',
        reporter: null,
        rawStatus: 'OPEN',
        rawPriority: 'LOW',
        resolvedAt: null,
        closedAt: null,
      } as ProjectWorkItem['details'],
    }),
  )[0]!;

  it('moves for a section group and edits for a value group', () => {
    expect(
      groupValueChange(
        null,
        { id: 's-2', key: 's-2', name: 'Done', kind: 'section', tasks: [] },
        task,
        metadata,
      ),
    ).toEqual({ kind: 'move', sectionId: 's-2' });
    expect(
      groupValueChange(
        'status',
        { id: 'status:st-doing', key: 'st-doing', name: 'Doing', kind: 'value', tasks: [] },
        task,
        metadata,
      ),
    ).toEqual({ kind: 'update', payload: { statusId: 'st-doing' } });
    expect(
      groupValueChange(
        'assigneeId',
        { id: 'assigneeId:__none__', key: null, name: 'Unassigned', kind: 'value', tasks: [] },
        task,
        metadata,
      ),
    ).toEqual({ kind: 'update', payload: { assigneeIds: [] } });
  });

  it('sets a custom field for a task and refuses it for a ticket', () => {
    const group = {
      id: 'custom:f-sev:o-high',
      key: 'o-high',
      name: 'High',
      kind: 'value' as const,
      tasks: [],
    };

    expect(groupValueChange('custom:f-sev', group, task, metadata)).toEqual({
      kind: 'field',
      fieldId: 'f-sev',
      payload: { optionIds: ['o-high'] },
    });
    expect(groupValueChange('custom:f-sev', group, ticket, metadata)).toMatchObject({
      kind: 'refused',
    });
  });
});

describe('by due date', () => {
  // Wednesday 14 October 2026.
  const now = new Date(2026, 9, 14, 10);

  it('puts rows under Asana’s date headings, and draws the empty ones too', () => {
    const groups = groupRows(
      rows(
        item({ id: 'late', dueDate: '2026-10-12T00:00:00.000Z' }),
        item({ id: 'today', dueDate: '2026-10-14T00:00:00.000Z' }),
        item({ id: 'friday', dueDate: '2026-10-16T00:00:00.000Z' }),
        item({ id: 'undated' }),
      ),
      'dueDate',
      metadata,
      now,
    );

    expect(groups.map((group) => [group.name, group.tasks.map((row) => row.id)])).toEqual([
      ['Overdue', ['late']],
      ['Today', ['today']],
      ['Tomorrow', []],
      ['This week', ['friday']],
      ['Next week', []],
      ['Later', []],
      ['No due date', ['undated']],
    ]);
  });

  it('sets the date a heading names when a row is dropped there', () => {
    const groups = groupRows(rows(item({ id: 'a' })), 'dueDate', metadata, now);
    const row = rows(
      item({ id: 'a', dueDate: '2026-10-14T00:00:00.000Z', dueAt: '2026-10-14T16:00:00.000Z' }),
    )[0]!;
    const named = (name: string) => groups.find((group) => group.name === name)!;

    expect(groupValueChange('dueDate', named('Tomorrow'), row, metadata, now)).toEqual({
      kind: 'update',
      payload: { dueDate: '2026-10-15T00:00:00.000Z', dueAt: '2026-10-15T16:00:00.000Z' },
    });
    expect(groupValueChange('dueDate', named('No due date'), row, metadata, now)).toEqual({
      kind: 'update',
      payload: { dueDate: null, dueAt: null },
    });
    expect(groupValueChange('dueDate', named('Overdue'), row, metadata, now)).toMatchObject({
      kind: 'refused',
    });
  });
});

describe('isManualOrder', () => {
  it('holds only with no sort and the section grouping', () => {
    expect(isManualOrder({ sorts: [], groupBy: null })).toBe(true);
    expect(isManualOrder({ sorts: [], groupBy: 'sectionId' })).toBe(true);
    expect(isManualOrder({ sorts: [{ field: 'dueDate', direction: 'ASC' }], groupBy: null })).toBe(
      false,
    );
    expect(isManualOrder({ sorts: [], groupBy: 'status' })).toBe(false);
  });
});
