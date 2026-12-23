import {
  AUTOMATION_SMS_MAX,
  CONTACT_EMAIL_FIELD_TYPES,
  CONTACT_MESSAGES_UNAVAILABLE_REASON,
  CONTACT_PHONE_FIELD_TYPES,
  contactFieldOf,
} from '@coretask/contracts';
import type { AutomationMetadata } from '@coretask/types';

import { Field } from '@/components/forms/field';
import { Select, SelectContent, SelectTrigger, SelectValue } from '@/components/ui/select';

import { RadioItem } from './radio-item';
import { VariableTextField } from './variable-text-field';

type Configuration = Record<string, unknown>;

/** A Radix select cannot hold "" on an item, so "nobody" gets a token. */
const NOBODY = 'NOBODY';

/** Which of the task's fields says where a message goes. */
function ContactFieldSelect({
  id,
  label,
  hint,
  types,
  empty,
  optional = false,
  disabled = false,
  configuration,
  metadata,
  onChange,
}: {
  id: string;
  label: string;
  hint: string;
  types: readonly string[];
  /** Said instead of the hint when the project has no such field. */
  empty: string;
  optional?: boolean;
  disabled?: boolean;
  configuration: Configuration;
  metadata: AutomationMetadata | undefined;
  onChange: (configuration: Configuration) => void;
}) {
  const fields = (metadata?.customFields ?? []).filter((field) => types.includes(field.type));
  const chosen = contactFieldOf(configuration);

  return (
    <Field label={label} htmlFor={id} hint={fields.length > 0 || disabled ? hint : empty}>
      <Select
        value={chosen ?? (optional ? NOBODY : '')}
        disabled={disabled}
        onValueChange={(value) => {
          // Radix answers a reset with an empty value; that is not a choice.
          if (!value) return;
          const { fieldId: _fieldId, ...rest } = configuration;
          onChange(value === NOBODY ? rest : { ...rest, fieldId: value });
        }}
      >
        <SelectTrigger id={id} className="w-full">
          <SelectValue placeholder="Choose a field" />
        </SelectTrigger>
        <SelectContent>
          {optional && <RadioItem value={NOBODY}>Nobody outside the workspace</RadioItem>}
          {fields.map((field) => (
            <RadioItem key={field.id} value={field.id}>
              {field.name}
            </RadioItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}

/** "Send an email", to an address held on the task as well as — or instead of — its people. */
export function EmailContactField({
  configuration,
  metadata,
  onChange,
}: {
  configuration: Configuration;
  metadata: AutomationMetadata | undefined;
  onChange: (configuration: Configuration) => void;
}) {
  const allowed = metadata?.capabilities?.contactEmail === true;
  // A rule that has one already can still be put right where none is allowed.
  const disabled = !allowed && contactFieldOf(configuration) === null;

  return (
    <ContactFieldSelect
      id="step-email-contact"
      label="Someone outside the workspace"
      hint={
        allowed
          ? 'They get your message and nothing else: no task, no link to it. Replies go to the assignee.'
          : CONTACT_MESSAGES_UNAVAILABLE_REASON
      }
      empty="Add an email field to this project to hold their address."
      types={CONTACT_EMAIL_FIELD_TYPES}
      optional
      disabled={disabled}
      configuration={configuration}
      metadata={metadata}
      onChange={onChange}
    />
  );
}

/** "Send a text message": which field holds the number, and what it says. */
export function SendSmsFields({
  configuration,
  metadata,
  onChange,
}: {
  configuration: Configuration;
  metadata: AutomationMetadata | undefined;
  onChange: (configuration: Configuration) => void;
}) {
  const body = typeof configuration['body'] === 'string' ? configuration['body'] : '';

  return (
    <div className="space-y-4">
      <ContactFieldSelect
        id="step-sms-contact"
        label="Phone number"
        hint="One number per task. Without a country code, it is read as a US or Canadian one."
        empty="Add a text field to this project to hold their number."
        types={CONTACT_PHONE_FIELD_TYPES}
        configuration={configuration}
        metadata={metadata}
        onChange={onChange}
      />
      <VariableTextField
        id="step-sms-body"
        label="Message"
        value={body}
        onChange={(next) => onChange({ ...configuration, body: next })}
        hint={`Say how to stop, such as “Reply STOP to opt out”. Up to ${AUTOMATION_SMS_MAX.toLocaleString('en-US')} characters; a long one is billed as several texts.`}
        multiline
      />
    </div>
  );
}
