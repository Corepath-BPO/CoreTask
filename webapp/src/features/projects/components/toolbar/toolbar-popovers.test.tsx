import { CustomFieldType } from '@coretask/contracts';
import type { ProjectFieldMetadata, ViewFilterCondition, ViewSettings } from '@coretask/types';
import { viewSettingsSchema } from '@coretask/validation';
import { fireEvent, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderWithProviders, setupUser } from '@/test/test-utils';

import { DEFAULT_VIEW_SETTINGS } from '../../lib/view-settings';

import { FilterPopover } from './filter-popover';
import { GroupPopover } from './group-popover';
import { OptionsPopover } from './options-popover';
import { SortPopover } from './sort-popover';

type UserEvent = ReturnType<typeof setupUser>;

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
      ],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'f-total',
      projectId: 'p-1',
      name: 'Total',
      description: null,
      type: CustomFieldType.FORMULA,
      isRequired: false,
      notifyOnChange: false,
      valueEditing: 'EDITORS',
      access: 'MANAGERS',
      isArchived: false,
      position: 2,
      settings: { expression: '1' },
      options: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  ],
  statuses: [{ id: 'st-1', name: 'To do', category: 'TODO', colorToken: 'gray' }],
  priorities: [],
  tags: [],
  sections: [{ id: 's-1', name: 'Backlog' }],
  assignees: [],
  members: [{ id: 'u-me', name: 'Me', email: 'me@x.dev', avatarUrl: null }],
};

const settings = (overrides: Partial<ViewSettings> = {}): ViewSettings => ({
  ...DEFAULT_VIEW_SETTINGS,
  columns: [{ field: 'title' }, { field: 'assigneeId' }],
  ...overrides,
});

describe('FilterPopover', () => {
  it('turns a quick chip into a condition and shows the count on the button', () => {
    const onChange = vi.fn();
    renderWithProviders(
      <FilterPopover settings={settings()} metadata={metadata} meId="u-me" onChange={onChange} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Filter' }));
    fireEvent.click(screen.getByRole('button', { name: 'Just my tasks' }));

    expect(onChange).toHaveBeenCalledWith({
      filters: {
        combinator: 'AND',
        conditions: [{ field: 'assigneeId', operator: 'IN', value: ['u-me'] }],
      },
    });
  });

  it('counts the conditions that hold, and clears them all at once', () => {
    const onChange = vi.fn();
    renderWithProviders(
      <FilterPopover
        settings={settings({
          filters: {
            combinator: 'AND',
            conditions: [{ field: 'title', operator: 'CONTAINS', value: 'x' }],
          },
          showCompleted: false,
        })}
        metadata={metadata}
        meId="u-me"
        onChange={onChange}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Filter, 2 active' }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }));

    expect(onChange).toHaveBeenCalledWith({
      filters: { combinator: 'AND', conditions: [] },
      showCompleted: true,
    });
  });

  describe('rows', { timeout: 15_000 }, () => {
    /**
     * The popover wired as a page wires it: what it changes comes back as its
     * settings. Every change has to be one the API takes, because the page
     * saves the settings and queries with them the moment they change.
     */
    function renderLive(initial: Partial<ViewSettings> = {}) {
      const sent: ViewFilterCondition[][] = [];

      function Page() {
        const [current, setCurrent] = useState(settings(initial));
        return (
          <FilterPopover
            settings={current}
            metadata={metadata}
            meId="u-me"
            onChange={(patch) => {
              const next = { ...current, ...patch };
              expect(viewSettingsSchema.safeParse(next).error).toBeUndefined();
              sent.push(next.filters.conditions);
              setCurrent(next);
            }}
          />
        );
      }

      renderWithProviders(<Page />);
      return { user: setupUser(), sent };
    }

    const holding = (...conditions: ViewFilterCondition[]): Partial<ViewSettings> => ({
      filters: { combinator: 'AND', conditions },
    });
    const open = (user: UserEvent) =>
      user.click(screen.getByRole('button', { name: /^Filter(, \d+ active)?$/ }));
    const rows = () => screen.queryAllByRole('group', { name: 'Filter' });
    const rowAt = (index: number) => within(rows()[index] as HTMLElement);

    const chooseField = async (user: UserEvent, index: number, name: string) => {
      await user.click(rowAt(index).getByRole('button', { name: 'Field' }));
      await user.click(screen.getByRole('option', { name }));
    };
    const chooseOperator = async (user: UserEvent, index: number, name: string) => {
      await user.click(rowAt(index).getByRole('combobox', { name: 'Operator' }));
      await user.click(screen.getByRole('option', { name }));
    };
    const typeValue = async (user: UserEvent, index: number, text: string) => {
      const input = rowAt(index).getByRole('textbox', { name: 'Name value' });
      await user.clear(input);
      await user.type(input, `${text}{Enter}`);
    };

    it('keeps a new row to itself until it has a value, then filters by it', async () => {
      const { user, sent } = renderLive();
      await open(user);
      await user.click(screen.getByRole('button', { name: 'Add filter' }));

      expect(rows()).toHaveLength(1);
      expect(sent).toEqual([]);

      await typeValue(user, 0, 'invoice');

      expect(sent.at(-1)).toEqual([{ field: 'title', operator: 'CONTAINS', value: 'invoice' }]);
      expect(rows()).toHaveLength(1);
      expect(screen.getByRole('button', { name: 'Filter, 1 active' })).toBeInTheDocument();
    });

    it('filters by a status chosen for a new row', async () => {
      const { user, sent } = renderLive();
      await open(user);
      await user.click(screen.getByRole('button', { name: 'Add filter' }));
      await chooseField(user, 0, 'Status');
      expect(sent).toEqual([]);

      await user.click(rowAt(0).getByRole('button', { name: 'Choose…' }));
      await user.click(screen.getByRole('menuitemcheckbox', { name: 'To do' }));

      expect(sent).toEqual([[{ field: 'status', operator: 'IN', value: ['st-1'] }]]);
    });

    it('stops filtering by a row whose field changed, and leaves it to be finished', async () => {
      const { user, sent } = renderLive(
        holding(
          { field: 'title', operator: 'CONTAINS', value: 'one' },
          { field: 'title', operator: 'CONTAINS', value: 'two' },
        ),
      );
      await open(user);
      await chooseField(user, 0, 'Status');

      // The first no longer says what it did, so it no longer holds; and it
      // stays where it was rather than dropping below the second.
      expect(sent.at(-1)).toEqual([{ field: 'title', operator: 'CONTAINS', value: 'two' }]);
      expect(rows()).toHaveLength(2);
      expect(rowAt(0).getByRole('button', { name: 'Field' })).toHaveTextContent('Status');

      await user.click(rowAt(0).getByRole('button', { name: 'Choose…' }));
      await user.click(screen.getByRole('menuitemcheckbox', { name: 'To do' }));

      expect(sent.at(-1)).toEqual([
        { field: 'status', operator: 'IN', value: ['st-1'] },
        { field: 'title', operator: 'CONTAINS', value: 'two' },
      ]);
    });

    it('waits for a value when the operator changes to one the old value does not fit', async () => {
      const { user, sent } = renderLive(
        holding({ field: 'status', operator: 'IN', value: ['st-1'] }),
      );
      await open(user);

      await chooseOperator(user, 0, 'is');
      expect(sent.at(-1)).toEqual([]);
      expect(rows()).toHaveLength(1);

      await user.click(rowAt(0).getByRole('combobox', { name: 'Status value' }));
      await user.click(screen.getByRole('option', { name: 'To do' }));
      expect(sent.at(-1)).toEqual([{ field: 'status', operator: 'EQUALS', value: 'st-1' }]);
    });

    it('needs no value for an operator that takes none', async () => {
      const { user, sent } = renderLive();
      await open(user);
      await user.click(screen.getByRole('button', { name: 'Add filter' }));
      await chooseOperator(user, 0, 'is empty');

      expect(sent).toEqual([[{ field: 'title', operator: 'IS_EMPTY' }]]);
    });

    it('stops filtering by a value that was cleared, and keeps its row', async () => {
      const { user, sent } = renderLive(
        holding(
          { field: 'title', operator: 'CONTAINS', value: 'one' },
          { field: 'status', operator: 'IN', value: ['st-1'] },
        ),
      );
      await open(user);

      await user.clear(rowAt(0).getByRole('textbox', { name: 'Name value' }));
      await user.tab();
      expect(sent.at(-1)).toEqual([{ field: 'status', operator: 'IN', value: ['st-1'] }]);

      // The last tick taken off is no choice at all, not "none of them".
      await user.click(rowAt(1).getByRole('button', { name: 'To do' }));
      await user.click(screen.getByRole('menuitemcheckbox', { name: 'To do' }));
      expect(sent.at(-1)).toEqual([]);
      // Only the list of choices closes; the rows behind it are still there.
      await user.keyboard('{Escape}');
      expect(rows()).toHaveLength(2);
    });

    it('lets unfinished rows be finished in any order', async () => {
      const { user, sent } = renderLive();
      await open(user);
      await user.click(screen.getByRole('button', { name: 'Add filter' }));
      await user.click(screen.getByRole('button', { name: 'Add filter' }));

      await typeValue(user, 1, 'second');
      expect(sent.at(-1)).toEqual([{ field: 'title', operator: 'CONTAINS', value: 'second' }]);
      expect(rowAt(1).getByRole('textbox', { name: 'Name value' })).toHaveValue('second');

      await typeValue(user, 0, 'first');
      expect(sent.at(-1)).toEqual([
        { field: 'title', operator: 'CONTAINS', value: 'first' },
        { field: 'title', operator: 'CONTAINS', value: 'second' },
      ]);
    });

    it('keeps a row being filled in when a chip changes the filters', async () => {
      const { user, sent } = renderLive();
      await open(user);
      await user.click(screen.getByRole('button', { name: 'Add filter' }));
      await user.click(screen.getByRole('button', { name: 'Just my tasks' }));

      expect(sent.at(-1)).toEqual([{ field: 'assigneeId', operator: 'IN', value: ['u-me'] }]);
      expect(rows()).toHaveLength(2);
    });

    it('drops a row nobody finished when the menu closes or everything is cleared', async () => {
      const { user, sent } = renderLive();
      await open(user);
      await user.click(screen.getByRole('button', { name: 'Add filter' }));
      await user.click(screen.getByRole('button', { name: 'Clear all' }));
      expect(rows()).toHaveLength(0);

      await user.click(screen.getByRole('button', { name: 'Add filter' }));
      await user.keyboard('{Escape}');
      await open(user);
      expect(rows()).toHaveLength(0);
      expect(sent).toEqual([]);
    });

    it('does not bring back a row removed, or changed, just after typing in it', async () => {
      const { user, sent } = renderLive(
        holding({ field: 'status', operator: 'IN', value: ['st-1'] }),
      );
      const kept = [{ field: 'status', operator: 'IN', value: ['st-1'] }];
      await open(user);
      const type = async () => {
        await user.click(screen.getByRole('button', { name: 'Add filter' }));
        await user.type(rowAt(1).getByRole('textbox', { name: 'Name value' }), 'inv');
      };

      await type();
      await user.click(rowAt(1).getByRole('button', { name: /^Remove/ }));
      expect(rows()).toHaveLength(1);
      expect(sent.at(-1) ?? kept).toEqual(kept);

      await type();
      await chooseField(user, 1, 'Severity');
      expect(rowAt(1).getByRole('button', { name: 'Field' })).toHaveTextContent('Severity');
      expect(sent.at(-1) ?? kept).toEqual(kept);
    });

    it('keeps text typed just before the menu closes', async () => {
      const { user, sent } = renderLive();
      await open(user);
      await user.click(screen.getByRole('button', { name: 'Add filter' }));
      await user.type(rowAt(0).getByRole('textbox', { name: 'Name value' }), 'invoice');
      await user.keyboard('{Escape}');

      expect(sent.at(-1)).toEqual([{ field: 'title', operator: 'CONTAINS', value: 'invoice' }]);
    });
  });
});

describe('SortPopover', () => {
  it('adds a sort and offers manual order as the way back', () => {
    const onChange = vi.fn();
    renderWithProviders(
      <SortPopover settings={settings()} metadata={metadata} onChange={onChange} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Sort' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add sort' }));

    expect(onChange).toHaveBeenCalledWith({ sorts: [{ field: 'title', direction: 'ASC' }] });
  });

  it('clears every sort from the manual-order choice', () => {
    const onChange = vi.fn();
    renderWithProviders(
      <SortPopover
        settings={settings({ sorts: [{ field: 'dueDate', direction: 'DESC' }] })}
        metadata={metadata}
        onChange={onChange}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Sort, 1 active' }));
    expect(screen.getByText(/Drag to reorder is off/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: 'Manual order' }));

    expect(onChange).toHaveBeenCalledWith({ sorts: [] });
  });
});

describe('GroupPopover', () => {
  it('offers due date and the project’s select field, but never a formula', () => {
    const onChange = vi.fn();
    renderWithProviders(
      <GroupPopover settings={settings()} metadata={metadata} onChange={onChange} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Group' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Due date' }));
    expect(onChange).toHaveBeenCalledWith({ groupBy: 'dueDate' });
    // A formula is never offered: nothing can be grouped by a value that is
    // worked out after the rows arrive.
    expect(screen.queryByRole('radio', { name: 'Total' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('radio', { name: 'Severity' }));
    expect(onChange).toHaveBeenCalledWith({ groupBy: 'custom:f-sev' });
    // Sections keep the order they are in: no order to choose.
    expect(screen.queryByRole('radiogroup', { name: 'Group order' })).not.toBeInTheDocument();
  });

  it('turns a field’s groups around, as the column menu does', () => {
    const onChange = vi.fn();
    renderWithProviders(
      <GroupPopover
        settings={settings({ groupBy: 'custom:f-sev' })}
        metadata={metadata}
        onChange={onChange}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Group, by Severity' }));
    const order = screen.getByRole('radiogroup', { name: 'Group order' });
    expect(within(order).getByRole('radio', { name: 'Ascending' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    fireEvent.click(within(order).getByRole('radio', { name: 'Descending' }));

    expect(onChange).toHaveBeenCalledWith({ groupOrder: 'DESC' });
  });
});

describe('OptionsPopover', () => {
  it('toggles a column, moves one, and switches density on the List', () => {
    const onChange = vi.fn();
    renderWithProviders(
      <OptionsPopover
        viewType="LIST"
        settings={settings()}
        metadata={metadata}
        onChange={onChange}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Options' }));
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Due date' }));
    expect(onChange).toHaveBeenLastCalledWith({
      columns: [{ field: 'title' }, { field: 'assigneeId' }, { field: 'dueDate' }],
    });

    fireEvent.click(screen.getByRole('button', { name: 'Move Assignee up' }));
    expect(onChange).toHaveBeenLastCalledWith({
      columns: [{ field: 'assigneeId' }, { field: 'title' }],
    });

    fireEvent.click(screen.getByRole('radio', { name: 'compact' }));
    expect(onChange).toHaveBeenLastCalledWith({ density: 'COMPACT' });

    // The name is the row's identity: always shown, never offered as a toggle.
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Name' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Move Name down' })).toBeInTheDocument();
  });

  it('chooses card fields on the Board and hides completed rows', () => {
    const onChange = vi.fn();
    renderWithProviders(
      <OptionsPopover
        viewType="BOARD"
        settings={settings()}
        metadata={metadata}
        onChange={onChange}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Options' }));
    expect(screen.queryByRole('radiogroup', { name: 'Row density' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Severity' }));
    expect(onChange).toHaveBeenLastCalledWith({ cardFields: ['custom:f-sev'] });

    fireEvent.click(screen.getByRole('checkbox', { name: 'Show completed tasks' }));
    expect(onChange).toHaveBeenLastCalledWith({ showCompleted: false });
  });
});
