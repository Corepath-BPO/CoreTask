import type { InboundWebhook, InboundWebhookDetail, UserRef } from '@coretask/types';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { setupUser } from '@/test/test-utils';

import { CustomizeWebhooksSection } from './customize-webhooks-section';

const create = vi.fn();
const update = vi.fn();
const reset = vi.fn();
const remove = vi.fn();
const navigate = vi.fn();
let webhooks: InboundWebhook[];
let detail: InboundWebhookDetail;
let metadata: { members: UserRef[]; assignees: UserRef[] } | undefined;

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }));

vi.mock('../../hooks/use-inbound-webhooks', () => ({
  useInboundWebhooks: () => ({ data: webhooks, isLoading: false }),
  useInboundWebhook: () => ({ data: detail }),
  useCreateInboundWebhook: () => ({ mutate: create, isPending: false }),
  useUpdateInboundWebhook: () => ({ mutate: update, isPending: false }),
  useResetInboundWebhookUrl: () => ({ mutate: reset, isPending: false }),
  useDeleteInboundWebhook: () => ({ mutate: remove, isPending: false }),
}));

vi.mock('../../hooks/use-projects', () => ({
  useProject: () => ({
    data: {
      sections: [
        { id: 's-1', name: 'Backlog' },
        { id: 's-2', name: 'New leads' },
      ],
    },
  }),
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

const WEBHOOK_URL =
  'https://api.example.org/api/v1/inbound/webhooks/cth_abcdefghijklmnopqrstuvwxyz012345';

const renderSection = (canEdit = true) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CustomizeWebhooksSection workspaceId="ws-1" projectId="p-1" canEdit={canEdit} />
    </QueryClientProvider>,
  );

beforeEach(() => {
  for (const mock of [create, update, reset, remove, navigate]) mock.mockReset();
  metadata = { members: [bea, cal], assignees: [bea] };
  const webhook: InboundWebhook = {
    id: 'w-1',
    projectId: 'p-1',
    name: 'GHL leads',
    url: WEBHOOK_URL,
    isActive: true,
    sectionId: null,
    titleTemplate: '{{ full_name || email }}',
    descriptionTemplate: null,
    keyTemplate: null,
    onRepeat: 'IGNORE',
    assigneeId: null,
    dueInDays: null,
    receivedCount: 2,
    lastReceivedAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
  };
  webhooks = [webhook];
  detail = {
    ...webhook,
    recent: [
      {
        id: 'r-2',
        outcome: 'TASK_CREATED',
        reason: null,
        taskId: 't-1',
        payload: { full_name: 'Ada Lovelace', email: 'ada@example.com', contact_id: 'c-1' },
        truncated: false,
        receivedAt: new Date().toISOString(),
      },
      {
        id: 'r-1',
        outcome: 'REJECTED',
        reason: 'The webhook is turned off.',
        taskId: null,
        payload: { email: 'old@example.com' },
        truncated: false,
        receivedAt: new Date().toISOString(),
      },
    ],
  };
});

const assignTo = (assigneeId: string) => {
  detail = { ...detail, assigneeId };
  webhooks = [detail];
};

const openWebhook = async (user: ReturnType<typeof setupUser>) => {
  await user.click(screen.getByRole('button', { name: /GHL leads/ }));
};

describe('CustomizeWebhooksSection', () => {
  it('lists the project’s webhooks and makes a new one', async () => {
    const user = setupUser();
    renderSection();

    expect(
      within(screen.getByRole('list', { name: 'Webhooks' })).getByText('GHL leads'),
    ).toBeInTheDocument();
    await user.type(screen.getByLabelText('New webhook name'), 'Zapier');
    await user.click(screen.getByRole('button', { name: 'Add webhook' }));
    expect(create).toHaveBeenCalledWith({ name: 'Zapier' }, expect.any(Object));
  });

  it('shows the URL to copy, and previews the task name from the last request', async () => {
    const user = setupUser();
    renderSection();
    await openWebhook(user);

    expect(screen.getByLabelText('Webhook URL')).toHaveValue(WEBHOOK_URL);
    expect(screen.getByRole('button', { name: /Copy the webhook URL/ })).toBeEnabled();
    expect(screen.getByTestId('webhook-title-preview')).toHaveTextContent('Ada Lovelace');

    await user.click(screen.getByRole('switch', { name: 'Take requests at this URL' }));
    expect(update).toHaveBeenLastCalledWith({ isActive: false });
  });

  it('puts a picked field where the cursor was, and saves the template', async () => {
    const user = setupUser();
    renderSection();
    await openWebhook(user);

    const key = screen.getByLabelText('One task per');
    await user.click(key);
    await user.click(screen.getByRole('button', { name: 'Insert contact_id' }));
    expect(key).toHaveValue('{{ contact_id }}');
    expect(update).toHaveBeenLastCalledWith({ keyTemplate: '{{ contact_id }}' });

    const title = screen.getByLabelText('Task name');
    await user.clear(title);
    await user.type(title, 'New lead:');
    await user.click(screen.getByRole('button', { name: 'Insert full_name' }));
    expect(title).toHaveValue('New lead: {{ full_name }}');
    expect(update).toHaveBeenLastCalledWith({ titleTemplate: 'New lead: {{ full_name }}' });
    expect(screen.getByTestId('webhook-title-preview')).toHaveTextContent('New lead: Ada Lovelace');
  });

  it('saves a cleared description as none, and a due date in days', async () => {
    detail = { ...detail, descriptionTemplate: 'Phone: {{ phone }}' };
    webhooks = [detail];
    const user = setupUser();
    renderSection();
    await openWebhook(user);

    await user.clear(screen.getByLabelText('Task description'));
    await user.tab();
    expect(update).toHaveBeenLastCalledWith({ descriptionTemplate: null });

    await user.type(screen.getByLabelText('Due after (days)'), '2');
    await user.tab();
    expect(update).toHaveBeenLastCalledWith({ dueInDays: 2 });
  });

  it('offers only people the project’s tasks can be given to', async () => {
    const user = setupUser();
    renderSection();
    await openWebhook(user);

    await user.click(screen.getByLabelText('Assign to'));
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual([
      'No one',
      'Bea Member',
    ]);
    await user.click(screen.getByRole('option', { name: 'Bea Member' }));
    expect(update).toHaveBeenLastCalledWith({ assigneeId: 'u-1' });
  });

  it('says nothing about an assignee who can be given its tasks', async () => {
    assignTo('u-1');
    const user = setupUser();
    renderSection();
    await openWebhook(user);

    const picker = screen.getByLabelText('Assign to');
    expect(picker).toHaveTextContent('Bea Member');
    expect(picker).not.toBeInvalid();
    expect(screen.queryByText(/arrive unassigned/)).not.toBeInTheDocument();
  });

  it('keeps showing an assignee who left the project, says why, and lets them be replaced', async () => {
    assignTo('u-2');
    const user = setupUser();
    renderSection();
    await openWebhook(user);

    const picker = screen.getByLabelText('Assign to');
    expect(picker).toHaveTextContent('Cal Outsider');
    expect(picker).toBeInvalid();
    expect(picker).toHaveAccessibleDescription(
      /Cal Outsider is not a member of this project, so new tasks arrive unassigned/,
    );
    // Opening the webhook must not clear or re-save what was chosen.
    expect(update).not.toHaveBeenCalled();

    await user.click(picker);
    await user.click(await screen.findByRole('option', { name: 'No one' }));
    expect(update).toHaveBeenLastCalledWith({ assigneeId: null });
  });

  it('shows an assignee who left the workspace as a former member', async () => {
    assignTo('u-gone');
    const user = setupUser();
    renderSection();
    await openWebhook(user);

    const picker = screen.getByLabelText('Assign to');
    expect(picker).toHaveTextContent('Former member');
    expect(picker).toHaveAccessibleDescription(/no longer in the workspace/);
  });

  it('calls nobody unassignable before it knows who is', async () => {
    assignTo('u-2');
    metadata = undefined;
    const user = setupUser();
    renderSection();
    await openWebhook(user);

    expect(screen.getByLabelText('Assign to')).not.toBeInvalid();
    expect(screen.queryByText(/arrive unassigned/)).not.toBeInTheDocument();
    expect(update).not.toHaveBeenCalled();
  });

  it('lists what arrived, why a request was turned away, and opens the task it made', async () => {
    const user = setupUser();
    renderSection();
    await openWebhook(user);

    expect(screen.getByText('2 received')).toBeInTheDocument();
    expect(screen.getByText('The webhook is turned off.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Open the task from “Ada Lovelace”' }));
    expect(navigate).toHaveBeenCalledWith(
      expect.objectContaining({ params: { projectId: 'p-1' }, search: { task: 't-1' } }),
    );
  });

  it('asks before giving the webhook a new URL or deleting it', async () => {
    const user = setupUser();
    renderSection();
    await openWebhook(user);

    await user.click(screen.getByRole('button', { name: 'Get a new URL' }));
    expect(reset).not.toHaveBeenCalled();
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Get a new URL' }),
    );
    expect(reset).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }),
    );
    expect(remove).toHaveBeenCalledWith('w-1', expect.any(Object));
  });

  it('sends people who cannot edit to an editor', () => {
    renderSection(false);
    expect(screen.getByText(/Ask a project editor to set one up/)).toBeInTheDocument();
    expect(screen.queryByLabelText('New webhook name')).not.toBeInTheDocument();
  });
});
