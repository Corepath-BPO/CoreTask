import type { AutomationMetadata } from '@coretask/types';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { setupUser } from '@/test/test-utils';

import type { CanvasNode } from '../lib/graph-edits';

import { NodeConfigFields } from './node-config-fields';

const metadata = {
  triggers: [],
  actions: [],
  conditions: [],
  conditionFields: [],
  sections: [],
  projects: [],
  statuses: [],
  priorities: [],
  members: [
    { id: 'u-1', name: 'Maya Okafor', email: 'maya@example.com', avatarUrl: null },
    { id: 'u-2', name: 'Jonas Feld', email: 'jonas@example.com', avatarUrl: null },
  ],
  customFields: [],
  webhookEndpoints: [
    { id: 'wh-1', name: 'n8n', host: 'n8n.example.com', enabled: true },
    { id: 'wh-2', name: 'Paused hook', host: 'old.example.com', enabled: false },
  ],
} as AutomationMetadata;

/** The panel for a "Create subtasks" step holding these rows, and what it writes. */
function renderSubtasks(
  subtasks: unknown[],
  { ai = false, aiDecides = false }: { ai?: boolean; aiDecides?: boolean } = {},
) {
  const onChange = vi.fn();
  const node = {
    id: 'n-1',
    type: 'ACTION',
    subtype: 'CREATE_SUBTASK',
    configuration: { subtasks, ...(aiDecides ? { aiDecides: true } : {}) },
    position: { x: 0, y: 0 },
    parentId: null,
    branchKey: null,
    order: 0,
  } as CanvasNode;

  // Whether a model is set up rides on the "Use AI…" entry, as from the server.
  const withAi = {
    ...metadata,
    actions: [
      {
        subtype: 'AI_ACTION',
        available: ai,
        reason: ai ? null : 'AI isn’t set up on this server yet.',
      },
    ],
  } as unknown as AutomationMetadata;

  render(<NodeConfigFields node={node} metadata={withAi} onChange={onChange} />);

  return onChange;
}

/** The list the last edit wrote. The form is controlled, so this is the test's only window. */
const written = (onChange: ReturnType<typeof vi.fn>) =>
  (onChange.mock.calls.at(-1)?.[0] as { subtasks: unknown[] }).subtasks;

describe('the subtask list', () => {
  it('shows each subtask as a line, with who it goes to and when it is due', () => {
    renderSubtasks([
      'Review the request',
      { title: 'Assign owner', assigneeId: 'u-1', dueInDays: 3 },
      { title: 'Set due date', dueDate: '2030-01-15' },
    ]);

    const list = screen.getByRole('list', { name: 'Subtasks' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(3);
    expect(screen.getByRole('button', { name: 'Review the request' })).toBeInTheDocument();

    // A face for the person — their initials, with no picture to show.
    expect(screen.getByRole('button', { name: 'Subtask 2 assignee' })).toHaveTextContent('MO');
    expect(screen.getByRole('button', { name: 'Subtask 2 due date' })).toHaveTextContent(
      '3 days after',
    );
    expect(screen.getByRole('button', { name: 'Subtask 3 due date' })).toHaveTextContent('Jan 15');
  });

  it('edits a title in place, from its pencil', () => {
    const onChange = renderSubtasks(['Review', 'Sign off']);

    fireEvent.click(screen.getByRole('button', { name: 'Edit subtask 2' }));
    const box = screen.getByRole('textbox', { name: 'Subtask 2 title' });
    expect(box).toHaveFocus();

    fireEvent.change(box, { target: { value: 'Sign off the request' } });

    expect(written(onChange)).toEqual([{ title: 'Review' }, { title: 'Sign off the request' }]);
  });

  it('assigns a row to somebody without touching the rows around it', async () => {
    const user = setupUser();
    const onChange = renderSubtasks(['Review', 'Sign off']);

    await user.click(screen.getByRole('button', { name: 'Subtask 2 assignee' }));
    await user.click(await screen.findByRole('option', { name: /Jonas Feld/ }));

    expect(written(onChange)).toEqual([
      { title: 'Review' },
      { title: 'Sign off', assigneeId: 'u-2' },
    ]);
  });

  it('takes the assignee off a row again, leaving the rest of it', async () => {
    const user = setupUser();
    const onChange = renderSubtasks([{ title: 'Review', assigneeId: 'u-1', dueInDays: 2 }]);

    await user.click(screen.getByRole('button', { name: 'Subtask 1 assignee' }));
    await user.click(await screen.findByRole('option', { name: 'Unassigned' }));

    // Gone rather than present-and-undefined, so the row reads as unassigned
    // wherever it is read next.
    expect(Object.keys(written(onChange)[0] as object)).toEqual(['title', 'dueInDays']);
  });

  it('dates a row a number of days after the rule runs', async () => {
    const user = setupUser();
    const onChange = renderSubtasks(['Review']);

    await user.click(screen.getByRole('button', { name: 'Subtask 1 due date' }));
    await user.click(await screen.findByRole('radio', { name: 'Days after the rule runs' }));

    expect(written(onChange)).toEqual([{ title: 'Review', dueInDays: 1 }]);
  });

  it('dates a row on a day of next week, and drops the day count it had', async () => {
    const user = setupUser();
    const onChange = renderSubtasks([{ title: 'Update the owner', dueInDays: 3 }]);

    await user.click(screen.getByRole('button', { name: 'Subtask 1 due date' }));
    await user.click(await screen.findByRole('radio', { name: 'A day next week' }));
    expect(written(onChange)).toEqual([{ title: 'Update the owner', dueWeekdayNextWeek: 1 }]);
  });

  it('shows and changes the day of next week a row is due', async () => {
    const user = setupUser();
    const onChange = renderSubtasks([{ title: 'Update the owner', dueWeekdayNextWeek: 2 }]);

    const button = screen.getByRole('button', { name: 'Subtask 1 due date' });
    expect(button).toHaveTextContent('Tuesday next week');

    await user.click(button);
    fireEvent.change(await screen.findByRole('combobox', { name: 'Subtask 1 day next week' }), {
      target: { value: '4' },
    });
    expect(written(onChange)).toEqual([{ title: 'Update the owner', dueWeekdayNextWeek: 4 }]);
  });

  it('counts those days as whole days, none below zero', async () => {
    const user = setupUser();
    const onChange = renderSubtasks([{ title: 'Review', dueInDays: 1 }]);

    await user.click(screen.getByRole('button', { name: 'Subtask 1 due date' }));
    const days = await screen.findByRole('spinbutton', {
      name: 'Subtask 1 days after the rule runs',
    });

    fireEvent.change(days, { target: { value: '5' } });
    expect(written(onChange)).toEqual([{ title: 'Review', dueInDays: 5 }]);

    fireEvent.change(days, { target: { value: '-2' } });
    expect(written(onChange)).toEqual([{ title: 'Review', dueInDays: 0 }]);
  });

  it('keeps a row on "a specific date" while the day is still being chosen', async () => {
    const user = setupUser();
    const onChange = renderSubtasks(['Review']);

    await user.click(screen.getByRole('button', { name: 'Subtask 1 due date' }));
    await user.click(await screen.findByRole('radio', { name: 'A specific date' }));

    // An empty date rather than none: which key the row holds is what keeps
    // the calendar showing until a day is picked — see `dueModeOf`.
    expect(written(onChange)).toEqual([{ title: 'Review', dueDate: '' }]);
  });

  it('stores the day picked from the calendar', async () => {
    const user = setupUser();
    const onChange = renderSubtasks([{ title: 'Review', dueDate: '2030-01-10' }]);

    await user.click(screen.getByRole('button', { name: 'Subtask 1 due date' }));
    await user.click(await screen.findByRole('button', { name: /January 15, 2030/ }));

    expect(written(onChange)).toEqual([{ title: 'Review', dueDate: '2030-01-15' }]);
  });

  it('removes a row with everything it carried', () => {
    const onChange = renderSubtasks(['Review', { title: 'Sign off', assigneeId: 'u-1' }]);

    fireEvent.click(screen.getByRole('button', { name: 'Edit subtask 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove subtask 1' }));

    expect(written(onChange)).toEqual([{ title: 'Sign off', assigneeId: 'u-1' }]);
  });

  it('adds a row to type into', () => {
    const onChange = renderSubtasks(['Review']);

    fireEvent.click(screen.getByRole('button', { name: 'Add subtask' }));

    expect(written(onChange)).toEqual([{ title: 'Review' }, { title: '' }]);
  });

  it('adds a variable to the end of a title', async () => {
    const user = setupUser();
    const onChange = renderSubtasks(['Inspect']);

    await user.click(screen.getByRole('button', { name: 'Add a variable to subtask 1' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Task name' }));

    expect(written(onChange)[0]).toMatchObject({ title: 'Inspect {{task.name}}' });
  });

  it('shows the options it cannot offer, and why', () => {
    renderSubtasks(['Review']);

    const collaborators = screen.getByRole('checkbox', { name: /assignees as collaborators/ });
    expect(collaborators).toBeChecked();
    expect(collaborators).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: /Let AI decide/ })).toBeDisabled();
    expect(screen.getByText('AI isn’t set up on this server yet.')).toBeInTheDocument();
  });

  it('lets AI choose from the list when a model is set up', () => {
    const onChange = renderSubtasks(['Review'], { ai: true });

    fireEvent.click(screen.getByRole('checkbox', { name: /Let AI decide/ }));

    expect(onChange.mock.calls.at(-1)?.[0]).toMatchObject({ aiDecides: true });
    expect(screen.getByText(/creates only the subtasks above that it needs/)).toBeInTheDocument();
  });

  it('can still be switched off once AI has gone away', () => {
    const onChange = renderSubtasks(['Review'], { aiDecides: true });

    const option = screen.getByRole('checkbox', { name: /Let AI decide/ });
    expect(option).toBeEnabled();
    fireEvent.click(option);

    expect(onChange.mock.calls.at(-1)?.[0]).toMatchObject({ aiDecides: undefined });
  });
});

/** The panel for one action step, and what it writes. */
function renderAction(subtype: string, configuration: Record<string, unknown>) {
  const onChange = vi.fn();
  const node = {
    id: 'n-2',
    type: 'ACTION',
    subtype,
    configuration,
    position: { x: 0, y: 0 },
    parentId: null,
    branchKey: null,
    order: 0,
  } as CanvasNode;

  render(<NodeConfigFields node={node} metadata={metadata} onChange={onChange} />);

  return onChange;
}

/*
 * The due-date step had no form at all — the switch fell to "nothing to
 * configure" — so the only day count a rule could ever hold was the one a
 * starter template wrote. These forms store numbers, because the runner reads
 * `Number(config.daysFromNow)` and the validator checks the kind.
 */
describe('the day-count and minute forms', () => {
  it('shows the stored day count and writes a number back', () => {
    const onChange = renderAction('SET_DUE_DATE', { daysFromNow: 7 });

    const days = screen.getByLabelText('Days from now');
    expect(days).toHaveValue(7);

    fireEvent.change(days, { target: { value: '3' } });
    expect(onChange).toHaveBeenLastCalledWith({ daysFromNow: 3 });
  });

  it('switches a due date to a day of next week, Monday first', async () => {
    const user = setupUser();
    const onChange = renderAction('SET_DUE_DATE', { daysFromNow: 7 });

    await user.click(screen.getByLabelText('When'));
    await user.click(screen.getByRole('option', { name: 'A day next week' }));

    expect(onChange).toHaveBeenLastCalledWith({ weekdayNextWeek: 1, daysFromNow: undefined });
  });

  it('shows a stored day of next week and changes it', async () => {
    const user = setupUser();
    const onChange = renderAction('SET_DUE_DATE', { weekdayNextWeek: 2 });

    expect(screen.queryByLabelText('Days from now')).toBeNull();
    expect(screen.getByLabelText('Day')).toHaveTextContent('Tuesday');

    await user.click(screen.getByLabelText('Day'));
    await user.click(screen.getByRole('option', { name: 'Friday' }));
    expect(onChange).toHaveBeenLastCalledWith({ weekdayNextWeek: 5 });
  });

  it('offers the start date the same form as the due date', () => {
    const onChange = renderAction('SET_START_DATE', {});

    fireEvent.change(screen.getByLabelText('Days from now'), { target: { value: '0' } });
    expect(onChange).toHaveBeenLastCalledWith({ daysFromNow: 0 });
  });

  it('asks the estimate step for minutes, and clears the key when emptied', () => {
    const onChange = renderAction('SET_ESTIMATE', { minutes: 90 });

    const minutes = screen.getByLabelText('Minutes');
    expect(minutes).toHaveValue(90);

    fireEvent.change(minutes, { target: { value: '' } });
    expect(onChange).toHaveBeenLastCalledWith({ minutes: undefined });
  });
});

describe('moving a task to another project', () => {
  const withProjects = {
    ...metadata,
    projects: [
      {
        id: 'p-2',
        name: 'Renewals',
        color: '#a855f7',
        sections: [
          { id: 's-21', name: 'Offer Sent' },
          { id: 's-22', name: 'Notify Tenant' },
        ],
      },
      { id: 'p-3', name: 'Maintenance', color: '#22c55e', sections: [] },
    ],
  } as AutomationMetadata;

  /** The panel for a "Move to another project" step, and what it writes. */
  function renderMove(configuration: Record<string, unknown>) {
    const onChange = vi.fn();
    const node = {
      id: 'n-1',
      type: 'ACTION',
      subtype: 'MOVE_TO_PROJECT',
      configuration,
      position: { x: 0, y: 0 },
      parentId: null,
      branchKey: null,
      order: 0,
    } as CanvasNode;

    render(<NodeConfigFields node={node} metadata={withProjects} onChange={onChange} />);

    return onChange;
  }

  it('asks the three questions in order, starting on a move', () => {
    renderMove({});

    expect(screen.getByLabelText('Choose an option')).toHaveTextContent(
      'Move task to another project',
    );
    expect(screen.getByRole('combobox', { name: 'Choose a project' })).toHaveTextContent(
      'Choose a project',
    );
    // Nothing to pick a section from until a project is chosen.
    expect(screen.getByLabelText('Choose a column/section')).toBeDisabled();
  });

  it('writes the project and clears any section chosen under the last one', async () => {
    const user = setupUser();
    const onChange = renderMove({ projectId: 'p-3', targetSectionId: 's-99' });

    await user.click(screen.getByRole('combobox', { name: 'Choose a project' }));
    await user.click(await screen.findByRole('option', { name: /Renewals/ }));

    expect(onChange).toHaveBeenLastCalledWith({ projectId: 'p-2', targetSectionId: undefined });
  });

  it('offers the sections of the chosen project, not of this one', () => {
    renderMove({ projectId: 'p-2', targetSectionId: 's-22' });

    expect(screen.getByRole('combobox', { name: 'Choose a project' })).toHaveTextContent(
      'Renewals',
    );
    expect(screen.getByLabelText('Choose a column/section')).toHaveTextContent('Notify Tenant');
  });

  it('switches between moving the task and adding it there too', async () => {
    const user = setupUser();
    const onChange = renderMove({ projectId: 'p-2' });

    await user.click(screen.getByLabelText('Choose an option'));
    await user.click(await screen.findByRole('option', { name: /Add task to another project/ }));
    expect(onChange).toHaveBeenLastCalledWith({ projectId: 'p-2', mode: 'ADD' });
  });

  it('drops the add back to a move', async () => {
    const user = setupUser();
    const onChange = renderMove({ projectId: 'p-2', mode: 'ADD' });

    expect(screen.getByLabelText('Choose an option')).toHaveTextContent(
      'Add task to another project',
    );
    await user.click(screen.getByLabelText('Choose an option'));
    await user.click(await screen.findByRole('option', { name: /Move task to another project/ }));
    expect(onChange).toHaveBeenLastCalledWith({ projectId: 'p-2' });
  });

  it('says an add moves a task already in that project to the section chosen', () => {
    renderMove({ projectId: 'p-2', mode: 'ADD' });
    expect(
      screen.getByText(/A task already in that project moves to the section chosen here/),
    ).toBeInTheDocument();
  });

  it('says nothing of that for a move, which takes the task out of here', () => {
    renderMove({ projectId: 'p-2' });
    expect(screen.queryByText(/A task already in that project/)).toBeNull();
  });

  it('clears the project from the field itself', async () => {
    const user = setupUser();
    const onChange = renderMove({ projectId: 'p-2', targetSectionId: 's-22' });

    await user.click(screen.getByRole('button', { name: 'Clear project' }));

    expect(onChange).toHaveBeenLastCalledWith({ projectId: undefined, targetSectionId: undefined });
  });
});

describe('sending a webhook', () => {
  it('offers the workspace endpoints and an ad-hoc URL, greying a disabled endpoint', async () => {
    const user = setupUser();
    renderAction('SEND_WEBHOOK', {});

    await user.click(screen.getByRole('combobox', { name: 'Send to' }));
    expect(await screen.findByRole('option', { name: /n8n/ })).toBeEnabled();
    expect(screen.getByRole('option', { name: /Paused hook/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(screen.getByRole('option', { name: /A URL I enter/ })).toBeInTheDocument();
  });

  it('writes the endpoint and clears any URL, so a step never names both', async () => {
    const user = setupUser();
    const onChange = renderAction('SEND_WEBHOOK', { url: 'https://old.example.com/hook' });

    await user.click(screen.getByRole('combobox', { name: 'Send to' }));
    await user.click(await screen.findByRole('option', { name: /n8n/ }));

    expect(onChange).toHaveBeenLastCalledWith({ endpointId: 'wh-1', url: '' });
  });

  it('shows the URL field for an ad-hoc address and flags a bad one without losing it', async () => {
    const user = setupUser();
    const onChange = renderAction('SEND_WEBHOOK', { url: 'not a url' });

    const input = screen.getByRole('textbox', { name: 'URL' });
    expect(input).toHaveValue('not a url');
    expect(screen.getByText(/enter a full url/i)).toBeInTheDocument();

    // The harness never feeds the change back, so the controlled input keeps
    // its value and a keystroke lands on the end of it.
    await user.type(input, 'h');
    expect(onChange).toHaveBeenLastCalledWith({ endpointId: '', url: 'not a urlh' });
  });

  it('edits extra fields as rows and stores them as such', async () => {
    const user = setupUser();
    const onChange = renderAction('SEND_WEBHOOK', {
      endpointId: 'wh-1',
      extraFields: [{ key: 'flow', value: 'renewals' }],
    });

    expect(screen.getByRole('textbox', { name: 'Field 1 name' })).toHaveValue('flow');

    await user.click(screen.getByRole('button', { name: 'Add field' }));
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        extraFields: [
          { key: 'flow', value: 'renewals' },
          { key: '', value: '' },
        ],
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Remove field 1' }));
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ extraFields: [] }));
  });
});

describe('sending an email', () => {
  function renderEmail(configuration: Record<string, unknown>) {
    const onChange = vi.fn();
    const node = {
      id: 'n-1',
      type: 'ACTION',
      subtype: 'SEND_EMAIL',
      configuration,
      position: { x: 0, y: 0 },
      parentId: null,
      branchKey: null,
      order: 0,
    } as CanvasNode;
    render(<NodeConfigFields node={node} metadata={metadata} onChange={onChange} />);
    return onChange;
  }

  it('chooses who hears from the people on the task', async () => {
    const user = setupUser();
    const onChange = renderEmail({ recipients: ['ASSIGNEE'], subject: 'Hi' });

    expect(screen.getByRole('checkbox', { name: 'The assignee' })).toBeChecked();
    await user.click(screen.getByRole('checkbox', { name: 'Collaborators' }));
    expect(onChange).toHaveBeenLastCalledWith({
      recipients: ['ASSIGNEE', 'COLLABORATORS'],
      subject: 'Hi',
    });
    // No box for an address: a rule does not send mail to whoever it likes.
    expect(screen.queryByRole('textbox', { name: /address/i })).toBeNull();
  });
});

describe('writing to somebody outside the workspace', () => {
  const FIRST = '019fc8d5-0000-7000-8000-0000000000a1';
  const EMAIL = '019fc8d5-0000-7000-8000-0000000000a2';
  const PHONE = '019fc8d5-0000-7000-8000-0000000000a3';

  function renderStep(
    subtype: string,
    configuration: Record<string, unknown>,
    { contactEmail = true, subject = 'TASK' as 'TASK' | 'TICKET' } = {},
  ) {
    const onChange = vi.fn();
    const node = {
      id: 'n-1',
      type: 'ACTION',
      subtype,
      configuration,
      position: { x: 0, y: 0 },
      parentId: null,
      branchKey: null,
      order: 0,
    } as CanvasNode;
    const withFields = {
      ...metadata,
      customFields: [
        { id: FIRST, name: 'Owner First Name', type: 'TEXT' },
        { id: EMAIL, name: 'Owner Email', type: 'EMAIL' },
        { id: PHONE, name: 'Owner Phone', type: 'TEXT' },
      ],
      capabilities: { contactEmail },
    } as unknown as AutomationMetadata;
    render(
      <NodeConfigFields node={node} metadata={withFields} subject={subject} onChange={onChange} />,
    );
    return onChange;
  }

  it('emails the address in one of the task’s email fields', async () => {
    const user = setupUser();
    const onChange = renderStep('SEND_EMAIL', { subject: 'Hi' });

    await user.click(screen.getByLabelText('Someone outside the workspace'));
    // Only a field that holds an address: a text field is not offered.
    expect(await screen.findByRole('option', { name: 'Owner Email' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Owner Phone' })).toBeNull();

    await user.click(screen.getByRole('option', { name: 'Owner Email' }));
    expect(onChange).toHaveBeenLastCalledWith({ subject: 'Hi', fieldId: EMAIL });
  });

  it('can be taken off again, leaving no trace of it', async () => {
    const user = setupUser();
    const onChange = renderStep('SEND_EMAIL', { subject: 'Hi', fieldId: EMAIL });

    await user.click(screen.getByLabelText('Someone outside the workspace'));
    await user.click(await screen.findByRole('option', { name: 'Nobody outside the workspace' }));
    expect(onChange).toHaveBeenLastCalledWith({ subject: 'Hi' });
  });

  it('is greyed with the reason where the workspace may not', () => {
    renderStep('SEND_EMAIL', { subject: 'Hi' }, { contactEmail: false });

    expect(screen.getByLabelText('Someone outside the workspace')).toBeDisabled();
    expect(screen.getByText(/aren’t turned on for this workspace/)).toBeInTheDocument();
  });

  it('is not offered on a ticket, which has no fields', () => {
    renderStep('SEND_EMAIL', { subject: 'Hi' }, { subject: 'TICKET' });
    expect(screen.queryByLabelText('Someone outside the workspace')).toBeNull();
  });

  it('shows a field in the message by its name, and stores it by its id', async () => {
    const user = setupUser();
    const body = `Hi {{field:${FIRST}}},`;
    const onChange = renderStep('SEND_SMS', { fieldId: PHONE, body });

    const box = screen.getByLabelText('Message');
    expect(box).toHaveValue('Hi {{Owner First Name}},');

    // Typed around, the field stays the field.
    fireEvent.change(box, { target: { value: 'Hello {{Owner First Name}},' } });
    expect(onChange).toHaveBeenLastCalledWith({
      fieldId: PHONE,
      body: `Hello {{field:${FIRST}}},`,
    });

    await user.click(screen.getByRole('button', { name: /variable/i }));
    await user.click(await screen.findByRole('menuitem', { name: 'Owner Email' }));
    expect(onChange.mock.calls.at(-1)?.[0]).toMatchObject({
      body: expect.stringContaining(`{{field:${EMAIL}}}`),
    });
  });
});

describe('ticket rules', () => {
  function renderNode(type: string, subtype: string, configuration: Record<string, unknown>) {
    const onChange = vi.fn();
    const node = {
      id: 'n-1',
      type,
      subtype,
      configuration,
      position: { x: 0, y: 0 },
      parentId: null,
      branchKey: null,
      order: 0,
    } as CanvasNode;
    render(<NodeConfigFields node={node} metadata={metadata} onChange={onChange} />);
    return onChange;
  }

  it('sets a ticket status from the ticket’s own list', async () => {
    const onChange = renderNode('ACTION', 'SET_TICKET_STATUS', {});
    const user = setupUser();

    await user.click(screen.getByLabelText('Ticket status'));
    await user.click(await screen.findByRole('option', { name: 'Triaged' }));
    expect(onChange).toHaveBeenLastCalledWith({ status: 'TRIAGED' });
  });

  it('narrows "ticket status changes" to one status, or back to any', async () => {
    const onChange = renderNode('TRIGGER', 'TICKET_STATUS_CHANGED', {});
    const user = setupUser();

    expect(screen.getByLabelText('When the status changes to')).toHaveTextContent('Any status');
    await user.click(screen.getByLabelText('When the status changes to'));
    await user.click(await screen.findByRole('option', { name: 'Resolved' }));
    expect(onChange).toHaveBeenLastCalledWith({ status: 'RESOLVED' });
  });
});

describe('who a step gives work to', () => {
  // Maya is a member of the project; Jonas is in the workspace only.
  const limited = { ...metadata, assignees: [metadata.members[0]] } as AutomationMetadata;

  function renderAction(subtype: string, configuration: Record<string, unknown>) {
    const node = {
      id: 'n-1',
      type: 'ACTION',
      subtype,
      configuration,
      position: { x: 0, y: 0 },
      parentId: null,
      branchKey: null,
      order: 0,
    } as CanvasNode;
    render(<NodeConfigFields node={node} metadata={limited} onChange={vi.fn()} />);
  }

  it('offers "Assign to" only the project’s people, as the rule will run', async () => {
    const user = setupUser();
    renderAction('ASSIGN_USER', {});

    await user.click(screen.getByLabelText('Assign to'));

    expect(await screen.findByRole('option', { name: 'Maya Okafor' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Jonas Feld' })).not.toBeInTheDocument();
  });

  it('still shows someone a rule named before the limit', () => {
    renderAction('ASSIGN_USER', { userId: 'u-2' });

    expect(screen.getByLabelText('Assign to')).toHaveTextContent('Jonas Feld');
  });

  it('gives a checklist row only to the project’s people, or whoever it names already', async () => {
    const user = setupUser();
    renderAction('CREATE_SUBTASK', {
      subtasks: [{ title: 'Review' }, { title: 'Sign off', assigneeId: 'u-2' }],
    });

    await user.click(screen.getByRole('button', { name: 'Subtask 1 assignee' }));

    expect(await screen.findByRole('option', { name: /Maya Okafor/ })).toBeInTheDocument();
    // Named by the second row, so still drawn — and still offered.
    expect(screen.getByRole('option', { name: /Jonas Feld/ })).toBeInTheDocument();
  });
});

describe('the Wait step', () => {
  function renderWait(configuration: Record<string, unknown>) {
    const onChange = vi.fn();
    const node = {
      id: 'n-1',
      type: 'DELAY',
      subtype: 'DELAY',
      configuration,
      position: { x: 0, y: 0 },
      parentId: null,
      branchKey: null,
      order: 0,
    } as CanvasNode;
    render(<NodeConfigFields node={node} metadata={metadata} onChange={onChange} />);
    return onChange;
  }

  it('shows how long it waits and writes a new length back', () => {
    const onChange = renderWait({ amount: 2, unit: 'DAYS' });

    const amount = screen.getByLabelText('Wait for');
    expect(amount).toHaveValue(2);
    expect(screen.getByLabelText('Unit')).toHaveTextContent('Days');

    fireEvent.change(amount, { target: { value: '5' } });
    expect(onChange).toHaveBeenLastCalledWith({ amount: 5, unit: 'DAYS' });
  });

  it('changes the unit and keeps the number', async () => {
    const onChange = renderWait({ amount: 3, unit: 'DAYS' });
    const user = setupUser();

    await user.click(screen.getByLabelText('Unit'));
    await user.click(await screen.findByRole('option', { name: 'Hours' }));
    expect(onChange).toHaveBeenLastCalledWith({ amount: 3, unit: 'HOURS' });
  });

  it('says what is wrong with a length it cannot wait', () => {
    renderWait({ amount: 91, unit: 'DAYS' });
    expect(screen.getByText('A rule waits 90 days at most.')).toBeInTheDocument();
  });

  it('clears the number when emptied, and asks for one', () => {
    const onChange = renderWait({ amount: 2, unit: 'HOURS' });

    fireEvent.change(screen.getByLabelText('Wait for'), { target: { value: '' } });
    expect(onChange).toHaveBeenLastCalledWith({ amount: undefined, unit: 'HOURS' });
  });
});

describe('the AI steps', () => {
  function renderStep(
    type: string,
    subtype: string,
    configuration: Record<string, unknown>,
    customFields: unknown[] = [],
  ) {
    const onChange = vi.fn();
    const node = {
      id: 'n-1',
      type,
      subtype,
      configuration,
      position: { x: 0, y: 0 },
      parentId: null,
      branchKey: null,
      order: 0,
    } as CanvasNode;
    render(
      <NodeConfigFields
        node={node}
        metadata={{ ...metadata, customFields } as AutomationMetadata}
        onChange={onChange}
      />,
    );
    return onChange;
  }

  it('writes the instructions for "Use AI…"', () => {
    const onChange = renderStep('ACTION', 'AI_ACTION', { allow: ['COMMENT'] });

    fireEvent.change(screen.getByLabelText('Instructions'), { target: { value: 'Triage it' } });
    expect(onChange).toHaveBeenLastCalledWith({ allow: ['COMMENT'], instructions: 'Triage it' });
  });

  it('ticks what AI may change, offering only the fields it can fill in', async () => {
    const onChange = renderStep('ACTION', 'AI_ACTION', { instructions: 'Triage', allow: [] }, [
      { id: 'f-1', name: 'Request type', type: 'SINGLE_SELECT', options: [] },
      { id: 'f-2', name: 'Lease ends', type: 'DATE', options: [] },
    ]);
    const user = setupUser();

    expect(screen.getByText('Choose at least one thing AI may change.')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Fill in Lease ends' })).toBeNull();

    await user.click(screen.getByRole('checkbox', { name: 'Change its priority' }));
    expect(onChange).toHaveBeenLastCalledWith({ instructions: 'Triage', allow: ['PRIORITY'] });

    await user.click(screen.getByRole('checkbox', { name: 'Fill in Request type' }));
    expect(onChange).toHaveBeenLastCalledWith({ instructions: 'Triage', allow: ['field:f-1'] });
  });

  it('asks the AI check for its question rather than a comparison', () => {
    const onChange = renderStep('CONDITION', 'FIELD_COMPARISON', { field: 'ai.check' });

    expect(screen.queryByLabelText('Choose an option')).toBeNull();
    fireEvent.change(screen.getByLabelText('Question'), { target: { value: 'Is it broken?' } });
    expect(onChange).toHaveBeenLastCalledWith({ field: 'ai.check', question: 'Is it broken?' });
  });
});
