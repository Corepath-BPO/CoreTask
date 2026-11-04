import type { CustomField, CustomFieldAccessDetail } from '@coretask/types';
import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { setupUser } from '@/test/test-utils';

import { CustomFieldCell } from '../cells/custom-field-cell';

import { FieldAccessDialog } from './field-access-dialog';

const setAccess = vi.fn();
const setValueEditing = vi.fn();
let access: CustomFieldAccessDetail;

vi.mock('../../hooks/use-field-access', () => ({
  useFieldAccess: () => ({ data: access, isLoading: false }),
  useSetFieldAccess: () => ({ mutate: setAccess, isPending: false }),
  useSetValueEditing: () => ({ mutate: setValueEditing, isPending: false }),
}));

const people = [
  { id: 'u-1', name: 'Maria Lopez', email: 'maria@acme.test', avatarUrl: null },
  { id: 'u-2', name: 'Sam Reyes', email: 'sam@acme.test', avatarUrl: null },
];

function field(overrides: Partial<CustomField> = {}): CustomField {
  return {
    id: 'f-1',
    projectId: 'p-1',
    name: 'Lease ref',
    description: null,
    type: 'TEXT',
    isRequired: false,
    notifyOnChange: false,
    valueEditing: 'EDITORS',
    access: 'MANAGERS',
    isArchived: false,
    position: 0,
    settings: {},
    options: [],
    createdAt: '2026-11-04T00:00:00Z',
    updatedAt: '2026-11-04T00:00:00Z',
    permissions: {
      editValues: true,
      changeField: true,
      changeOptions: true,
      changeAccess: true,
      setValueEditing: true,
    },
    ...overrides,
  };
}

beforeEach(() => {
  setAccess.mockReset();
  setValueEditing.mockReset();
  access = {
    fieldId: 'f-1',
    name: 'Lease ref',
    access: 'MANAGERS',
    members: [],
    canChangeAccess: true,
  };
});

describe('FieldAccessDialog', () => {
  it('limits the field to its admins and editors, with the people chosen', async () => {
    const user = setupUser();
    render(
      <FieldAccessDialog
        workspaceId="w-1"
        projectId="p-1"
        field={field()}
        people={people}
        onOpenChange={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('radio', { name: /Only its admins and editors/ }));
    await user.click(screen.getByRole('combobox', { name: 'Add someone' }));
    await user.click(screen.getByRole('option', { name: 'Sam Reyes' }));
    expect(
      within(screen.getByRole('list', { name: 'Field members' })).getByText('Sam Reyes'),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Save field access' }));
    expect(setAccess).toHaveBeenCalledWith({
      access: 'MEMBERS',
      members: [{ userId: 'u-2', level: 'EDITOR' }],
    });
  });

  it('lets a project admin limit its values to project admins', async () => {
    const user = setupUser();
    render(
      <FieldAccessDialog
        workspaceId="w-1"
        projectId="p-1"
        field={field()}
        people={people}
        onOpenChange={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('radio', { name: /Project admins only/ }));
    expect(setValueEditing).toHaveBeenCalledWith('ADMINS');
  });

  it('shows someone without the right what is set, and changes nothing', () => {
    access = {
      ...access,
      access: 'MEMBERS',
      members: [{ user: people[0]!, level: 'ADMIN' }],
      canChangeAccess: false,
    };
    render(
      <FieldAccessDialog
        workspaceId="w-1"
        projectId="p-1"
        field={field({
          valueEditing: 'ADMINS',
          permissions: {
            editValues: false,
            changeField: false,
            changeOptions: false,
            changeAccess: false,
            setValueEditing: false,
          },
        })}
        people={people}
        onOpenChange={vi.fn()}
      />,
    );

    expect(screen.getByRole('radio', { name: /Only its admins and editors/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: /Only its admins and editors/ })).toBeDisabled();
    expect(screen.getByRole('radio', { name: /Project admins only/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: /Project admins only/ })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save field access' })).not.toBeInTheDocument();
    expect(screen.getByText(/Only this field’s admins, or a workspace admin/)).toBeInTheDocument();
  });
});

describe('a locked value', () => {
  it('shows read only, and says who may change it', () => {
    render(
      <CustomFieldCell
        field={field({
          valueEditing: 'ADMINS',
          permissions: {
            editValues: false,
            changeField: false,
            changeOptions: false,
            changeAccess: false,
            setValueEditing: false,
          },
        })}
        value={
          {
            customFieldId: 'f-1',
            text: 'L-1',
            number: null,
            date: null,
            checkbox: null,
            optionIds: [],
            userIds: [],
          } as never
        }
        metadata={undefined}
        canEdit
        taskTitle="Renew"
        onSave={vi.fn()}
      />,
    );

    expect(
      screen.getByRole('img', { name: 'Only this project’s admins can change “Lease ref”.' }),
    ).toBeInTheDocument();
    expect(screen.getByText('L-1')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });
});
