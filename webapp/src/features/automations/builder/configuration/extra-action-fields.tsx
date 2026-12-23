import {
  AUTOMATION_EMAIL_RECIPIENT_LABEL,
  AutomationEmailRecipient,
  contactFieldOf,
  emailRecipientsOf,
} from '@coretask/contracts';
import type { AutomationMetadata } from '@coretask/types';

import { Field } from '@/components/forms/field';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectTrigger, SelectValue } from '@/components/ui/select';
import { assignablePeople } from '@/features/tasks/lib/assignable';

import { EmailContactField } from './contact-message-fields';
import { RadioItem } from './radio-item';
import { MultiSelect } from './value-controls';
import { VariableTextField } from './variable-text-field';

type Configure = (configuration: Record<string, unknown>) => void;

/** A Radix select cannot hold "" on an item, so "nothing chosen" gets a token. */
const NONE = 'NONE';

/** "Change completion status to…": complete or incomplete. */
export function CompletionFields({
  configuration,
  onChange,
}: {
  configuration: Record<string, unknown>;
  onChange: Configure;
}) {
  const complete = configuration['completed'] !== false;

  return (
    <Field
      label="Completion status"
      htmlFor="step-completed"
      hint="Uses the project’s Done status, or its first open one to reopen."
    >
      <Select
        value={complete ? 'COMPLETE' : 'INCOMPLETE'}
        onValueChange={(value) => onChange({ ...configuration, completed: value === 'COMPLETE' })}
      >
        <SelectTrigger id="step-completed" className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <RadioItem value="COMPLETE">Complete</RadioItem>
          <RadioItem value="INCOMPLETE">Incomplete</RadioItem>
        </SelectContent>
      </Select>
    </Field>
  );
}

/** "Create a task…": a name, and optionally where it goes and who has it. */
export function CreateTaskFields({
  configuration,
  metadata,
  onChange,
}: {
  configuration: Record<string, unknown>;
  metadata: AutomationMetadata | undefined;
  onChange: Configure;
}) {
  const text = (key: string) =>
    typeof configuration[key] === 'string' ? (configuration[key] as string) : '';
  const set = (key: string, value: unknown) => onChange({ ...configuration, [key]: value });

  return (
    <div className="space-y-4">
      <VariableTextField
        id="step-title"
        label="Task name"
        value={text('title')}
        onChange={(value) => set('title', value)}
        placeholder="e.g. Follow up on {{task.name}}"
      />

      <Field label="Section" htmlFor="step-create-section" hint="Left empty, the first section.">
        <Select
          value={text('sectionId') || NONE}
          onValueChange={(value) => set('sectionId', value === NONE ? undefined : value)}
        >
          <SelectTrigger id="step-create-section" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <RadioItem value={NONE}>The first section</RadioItem>
            {(metadata?.sections ?? []).map((section) => (
              <RadioItem key={section.id} value={section.id}>
                {section.name}
              </RadioItem>
            ))}
          </SelectContent>
        </Select>
      </Field>

      <Field label="Assignee" htmlFor="step-create-assignee">
        <Select
          value={text('assigneeId') || NONE}
          onValueChange={(value) => set('assigneeId', value === NONE ? undefined : value)}
        >
          <SelectTrigger id="step-create-assignee" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <RadioItem value={NONE}>Nobody</RadioItem>
            {/* The project's members and the owner, and whoever is named already. */}
            {assignablePeople(
              metadata?.assignees,
              metadata?.members,
              metadata?.members.find((member) => member.id === text('assigneeId')),
            ).map((member) => (
              <RadioItem key={member.id} value={member.id}>
                {member.name}
              </RadioItem>
            ))}
          </SelectContent>
        </Select>
      </Field>

      <Field
        label="Due in (days)"
        htmlFor="step-create-due"
        hint="0 is the day the rule runs. Left empty, no due date."
      >
        <Input
          id="step-create-due"
          type="number"
          min={0}
          step={1}
          value={
            typeof configuration['dueInDays'] === 'number' ? String(configuration['dueInDays']) : ''
          }
          onChange={(event) =>
            set(
              'dueInDays',
              event.target.value === '' ? undefined : Math.trunc(Number(event.target.value)),
            )
          }
        />
      </Field>

      <VariableTextField
        id="step-create-description"
        label="Description"
        value={text('description')}
        onChange={(value) => set('description', value || undefined)}
        multiline
      />
    </div>
  );
}

/** "Add or remove collaborators": who joins the task, and who leaves it. */
export function CollaboratorFields({
  configuration,
  metadata,
  onChange,
}: {
  configuration: Record<string, unknown>;
  metadata: AutomationMetadata | undefined;
  onChange: Configure;
}) {
  const people = (key: string) =>
    Array.isArray(configuration[key])
      ? (configuration[key] as unknown[]).filter((id): id is string => typeof id === 'string')
      : [];
  const options = (metadata?.members ?? []).map((member) => ({
    value: member.id,
    label: member.name,
    avatarUrl: member.avatarUrl,
  }));

  return (
    <div className="space-y-4">
      <Field label="Add" htmlFor="step-collaborators-add">
        <MultiSelect
          id="step-collaborators-add"
          options={options}
          values={people('add')}
          onChange={(add) => onChange({ ...configuration, add })}
          placeholder="Choose people to add"
        />
      </Field>
      <Field label="Remove" htmlFor="step-collaborators-remove">
        <MultiSelect
          id="step-collaborators-remove"
          options={options}
          values={people('remove')}
          onChange={(remove) => onChange({ ...configuration, remove })}
          placeholder="Choose people to remove"
        />
      </Field>
    </div>
  );
}

/**
 * "Send an email": who hears, and what it says. People on the task — the
 * assignee, its collaborators, whoever made it — and somebody outside the
 * workspace, at the address in one of its fields. Never a typed address.
 */
export function SendEmailFields({
  configuration,
  metadata,
  subject = 'TASK',
  onChange,
}: {
  configuration: Record<string, unknown>;
  metadata: AutomationMetadata | undefined;
  /** What the rule is about: a ticket has no fields to hold an address. */
  subject?: 'TASK' | 'TICKET';
  onChange: Configure;
}) {
  const recipients = emailRecipientsOf(configuration);
  const text = (key: string) =>
    typeof configuration[key] === 'string' ? (configuration[key] as string) : '';
  const toggle = (recipient: AutomationEmailRecipient, on: boolean) =>
    onChange({
      ...configuration,
      recipients: on
        ? [...recipients, recipient]
        : recipients.filter((entry) => entry !== recipient),
    });

  return (
    <div className="space-y-4">
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Send to</legend>
        {Object.values(AutomationEmailRecipient).map((recipient) => (
          <label key={recipient} className="flex cursor-pointer items-center gap-2 text-sm">
            <Checkbox
              checked={recipients.includes(recipient)}
              onCheckedChange={(checked) => toggle(recipient, checked === true)}
            />
            {AUTOMATION_EMAIL_RECIPIENT_LABEL[recipient]}
          </label>
        ))}
        <p className="text-xs text-muted-foreground">They receive it with a link to the task.</p>
      </fieldset>
      {subject === 'TASK' && (
        <EmailContactField configuration={configuration} metadata={metadata} onChange={onChange} />
      )}
      <VariableTextField
        id="step-email-subject"
        label="Subject"
        value={text('subject')}
        onChange={(next) => onChange({ ...configuration, subject: next })}
        placeholder="About {{task.name}}"
      />
      <VariableTextField
        id="step-email-body"
        label="Message"
        multiline
        value={text('body')}
        onChange={(body) => onChange({ ...configuration, body })}
        {...(contactFieldOf(configuration)
          ? {
              hint: 'Write a link as [Book a time](https://…). On a line of its own it becomes a button.',
            }
          : {})}
      />
    </div>
  );
}
