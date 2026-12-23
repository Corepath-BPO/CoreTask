/**
 * Messages a rule sends to somebody outside the workspace — a property owner,
 * a customer — at the address or phone number held in a field on the task.
 *
 * Held in a field, never typed into the rule: the rule says "the owner's
 * email", and the task in front of it says whose that is. A server switches
 * this on for the workspaces it trusts with it (`CONTACT_MESSAGES_WORKSPACE_IDS`),
 * because the mail goes out under the server's own name and texts cost money.
 */
import { CustomFieldType } from './colors.js';

/** The field types that can hold an address to write to. */
export const CONTACT_EMAIL_FIELD_TYPES: readonly string[] = [CustomFieldType.EMAIL];

/** And a phone number: there is no phone type, so a number is kept as text. */
export const CONTACT_PHONE_FIELD_TYPES: readonly string[] = [CustomFieldType.TEXT];

export const CONTACT_MESSAGES_UNAVAILABLE_REASON =
  'Messages to people outside the workspace aren’t turned on for this workspace.';
export const SMS_UNAVAILABLE_REASON = 'Text messages aren’t set up on this server.';

/** The longest text one step sends; carriers' gateways refuse more. */
export const AUTOMATION_SMS_MAX = 1_600;

/** The field an email or text step reads its recipient from, or null. */
export function contactFieldOf(configuration: Record<string, unknown>): string | null {
  const id = configuration['fieldId'];
  return typeof id === 'string' && id.trim() !== '' ? id : null;
}

const EMAIL_ADDRESS = /^[^\s@,;<>()"]+@[^\s@,;<>()"]+\.[^\s@,;<>()".]{2,}$/;

/** One plain address, trimmed — or null for a blank, a list, or a name with one in it. */
export function contactEmailAddress(value: string | null | undefined): string | null {
  const address = value?.trim() ?? '';
  return address.length <= 254 && EMAIL_ADDRESS.test(address) ? address : null;
}

/**
 * A phone number as carriers take it: "+17135550100".
 *
 * People type "(713) 555-0100", so a number with no country code is read as a
 * US or Canadian one. Anything that is not clearly one number — an extension,
 * two numbers in one box, words — is null rather than a guess: a text sent to
 * a stranger cannot be taken back.
 */
export function contactPhoneNumber(value: string | null | undefined): string | null {
  const text = value?.trim() ?? '';
  if (!/^\+?[\d\s().\-\u2010-\u2015]+$/.test(text)) return null;

  const digits = text.replace(/\D/g, '');
  if (text.startsWith('+') && !digits.startsWith('1')) {
    return /^[2-9]\d{7,14}$/.test(digits) ? `+${digits}` : null;
  }

  const national = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
  // Area code and exchange both start at 2: "555-0100" and "000…" are not numbers.
  return /^[2-9]\d{2}[2-9]\d{6}$/.test(national) ? `+1${national}` : null;
}
