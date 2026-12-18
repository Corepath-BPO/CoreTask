import { TaskKind } from '@coretask/contracts';
import type { TaskTemplate, UserRef } from '@coretask/types';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { setupUser } from '@/test/test-utils';

import { CustomizeTemplatesSection } from './customize-templates-section';

const save = vi.fn();
let template: TaskTemplate;
let metadata: { members: UserRef[]; assignees: UserRef[] } | undefined;

vi.mock('../../hooks/use-task-templates', () => ({
  useTaskTemplates: () => ({ data: [template], isLoading: false }),
  useSaveTaskTemplate: () => ({ mutate: save, isPending: false }),
  useDeleteTaskTemplate: () => ({ mutate: vi.fn(), isPending: false }),
  useUseTaskTemplate: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock('../../hooks/use-project-views', () => ({
  useFieldMetadata: () => ({ data: metadata }),
}));

const person = (id: string, name: string): UserRef => ({
  id,
  name,
  email: `${id}@example.com`,
  avatarUrl: null,
});
const bea = person('u-1', 'Bea Member');
/** In the workspace, but not given this project's tasks. */
const cal = person('u-2', 'Cal Outsider');

const section = () => <CustomizeTemplatesSection workspaceId="ws-1" projectId="p-1" canEdit />;

/** Opens the template for editing, with `assigneeId` saved on it. */
const editTemplate = async (assigneeId: string | null) => {
  template = { ...template, assigneeId };
  const user = setupUser();
  const view = render(section());
  await user.click(screen.getByRole('button', { name: 'Edit' }));
  return { user, view, picker: screen.getByLabelText('Assignee') };
};

const saveTemplate = (user: ReturnType<typeof setupUser>) =>
  user.click(screen.getByRole('button', { name: 'Save template' }));

const savedWith = (assigneeId: string | null) =>
  expect(save).toHaveBeenLastCalledWith(
    { templateId: 't-1', draft: expect.objectContaining({ assigneeId }) },
    expect.anything(),
  );

beforeEach(() => {
  save.mockReset();
  metadata = { members: [bea, cal], assignees: [bea] };
  template = {
    id: 't-1',
    projectId: 'p-1',
    name: 'Lease renewal',
    title: 'Renew the lease',
    description: null,
    kind: TaskKind.TASK,
    priority: null,
    assigneeId: null,
    dueInDays: null,
    subtasks: [],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
});

describe('CustomizeTemplatesSection assignee', () => {
  it('offers only people the project’s tasks can be given to', async () => {
    const { user, picker } = await editTemplate(null);

    await user.click(picker);
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual([
      'Nobody',
      'Bea Member',
    ]);
    await user.click(screen.getByRole('option', { name: 'Bea Member' }));
    await saveTemplate(user);
    savedWith('u-1');
  });

  it('says nothing about an assignee who can be given its tasks', async () => {
    const { picker } = await editTemplate('u-1');

    expect(picker).toHaveTextContent('Bea Member');
    expect(picker).not.toBeInvalid();
    expect(screen.queryByText(/arrive unassigned/)).not.toBeInTheDocument();
  });

  it('keeps showing an assignee who left the project, says why, and lets them be replaced', async () => {
    const { user, picker } = await editTemplate('u-2');

    expect(picker).toHaveTextContent('Cal Outsider');
    expect(picker).toBeInvalid();
    expect(picker).toHaveAccessibleDescription(
      /Cal Outsider is not a member of this project, so new tasks arrive unassigned/,
    );

    await user.click(picker);
    await user.click(await screen.findByRole('option', { name: 'Nobody' }));
    // Nothing is saved yet, so the warning follows the choice on screen.
    expect(picker).not.toBeInvalid();
    expect(screen.queryByText(/arrive unassigned/)).not.toBeInTheDocument();
    await saveTemplate(user);
    savedWith(null);
  });

  it('shows an assignee who left the workspace as a former member', async () => {
    const { user, picker } = await editTemplate('u-gone');

    expect(picker).toHaveTextContent('Former member');
    expect(picker).toBeInvalid();
    expect(picker).toHaveAccessibleDescription(
      /no longer in the workspace, so new tasks arrive unassigned/,
    );

    // Saving something else about the template must not clear who was chosen.
    await saveTemplate(user);
    savedWith('u-gone');
  });

  it('calls nobody unassignable before it knows who is, and keeps the choice', async () => {
    metadata = undefined;
    const { user, view, picker } = await editTemplate('u-2');

    expect(picker).not.toBeInvalid();
    expect(screen.queryByText(/arrive unassigned/)).not.toBeInTheDocument();
    await saveTemplate(user);
    savedWith('u-2');

    metadata = { members: [bea, cal], assignees: [bea] };
    view.rerender(section());
    expect(picker).toHaveTextContent('Cal Outsider');
    expect(picker).toBeInvalid();
    await saveTemplate(user);
    savedWith('u-2');
  });
});
