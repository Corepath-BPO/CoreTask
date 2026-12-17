/**
 * Incoming webhooks — a URL a tool posts to, each request a task in a project.
 *
 * For tools that can call a URL but cannot sign in or set a header, like
 * GoHighLevel's Webhook action: the token in the URL is the credential, as a
 * calendar link's is. What a request becomes is set by templates over the
 * fields it posted, `{{ full_name }}` or `{{ contact.email || email }}`, which
 * the API renders and the panel previews with the same code.
 */

export const InboundWebhookOutcome = {
  TASK_CREATED: 'TASK_CREATED',
  /** The key matched an earlier task, and the webhook comments on repeats. */
  COMMENTED: 'COMMENTED',
  /** The key matched an earlier task, and the webhook ignores repeats. */
  DUPLICATE: 'DUPLICATE',
  REJECTED: 'REJECTED',
} as const;
export type InboundWebhookOutcome =
  (typeof InboundWebhookOutcome)[keyof typeof InboundWebhookOutcome];

/** What a request does when its key already made a task. */
export const InboundWebhookRepeat = {
  IGNORE: 'IGNORE',
  COMMENT: 'COMMENT',
} as const;
export type InboundWebhookRepeat = (typeof InboundWebhookRepeat)[keyof typeof InboundWebhookRepeat];
export const INBOUND_WEBHOOK_REPEATS = Object.values(InboundWebhookRepeat);

export const INBOUND_WEBHOOK_REPEAT_LABEL: Record<InboundWebhookRepeat, string> = {
  IGNORE: 'Ignore it',
  COMMENT: 'Comment on the first task',
};

export const INBOUND_WEBHOOK_TOKEN_PREFIX = 'cth_';
/** Random bytes behind a token; base64url makes 32 characters of them. */
export const INBOUND_WEBHOOK_TOKEN_BYTES = 24;
export const MAX_INBOUND_WEBHOOKS_PER_PROJECT = 10;
export const INBOUND_WEBHOOK_NAME_MAX = 80;
export const INBOUND_WEBHOOK_TITLE_TEMPLATE_MAX = 500;
export const INBOUND_WEBHOOK_DESCRIPTION_TEMPLATE_MAX = 5_000;
export const INBOUND_WEBHOOK_KEY_TEMPLATE_MAX = 200;
export const INBOUND_WEBHOOK_MAX_DUE_DAYS = 365;
/** How many requests the panel lists, newest first. */
export const INBOUND_WEBHOOK_RECENT = 20;
/** The JSON kept of one request, for the panel to show and map fields from. */
export const INBOUND_WEBHOOK_PAYLOAD_KEEP_BYTES = 16_384;
/** Fields listed in a task's description when the webhook has no template for it. */
export const INBOUND_WEBHOOK_LISTED_FIELDS = 100;

/**
 * The title a new webhook starts with: a person's or a thing's name under
 * the names tools commonly give it, GoHighLevel's `full_name` first.
 */
export const INBOUND_WEBHOOK_DEFAULT_TITLE =
  '{{ full_name || name || title || subject || email || phone }}';

const TOKEN_PATTERN = new RegExp(
  `^${INBOUND_WEBHOOK_TOKEN_PREFIX}[A-Za-z0-9_-]{${Math.ceil((INBOUND_WEBHOOK_TOKEN_BYTES * 4) / 3)}}$`,
);

/** Whether a URL segment could be a webhook's token, before asking the database. */
export function isInboundWebhookToken(value: string): boolean {
  return TOKEN_PATTERN.test(value);
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

const PLACEHOLDER = /\{\{\s*([^{}]*?)\s*\}\}/g;
const QUOTED = /^(?:"([^"]*)"|'([^']*)')$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * The value at a path: `contact.email`, `tags.0` or `tags[0]`. A key that is
 * the whole path wins, so a field named "Lead Source" or "a.b" is reachable
 * as it is.
 */
export function readInboundField(payload: unknown, path: string): unknown {
  const wanted = path.trim();
  if (!wanted || !isRecord(payload)) return undefined;
  if (Object.prototype.hasOwnProperty.call(payload, wanted)) return payload[wanted];

  let value: unknown = payload;
  for (const part of wanted.replace(/\[(\d+)\]/g, '.$1').split('.')) {
    const key = part.trim();
    if (!key || !isRecord(value) || !Object.prototype.hasOwnProperty.call(value, key)) {
      return undefined;
    }
    value = value[key];
  }
  return value;
}

function isPrimitive(value: unknown): value is string | number | boolean {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

/** A value as text: lists of plain values joined, anything deeper as JSON. */
export function inboundFieldText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (isPrimitive(value)) return String(value);
  if (Array.isArray(value) && value.every(isPrimitive)) {
    return value.map(String).filter(Boolean).join(', ');
  }
  return JSON.stringify(value);
}

/**
 * Fills a template's `{{ … }}` placeholders from the payload. Options are
 * tried left to right — `{{ full_name || email }}` — and a quoted one is
 * literal text: `{{ company || "No company" }}`. A placeholder nothing fills
 * becomes empty; text outside the braces stays as written.
 */
export function renderInboundTemplate(template: string, payload: unknown): string {
  return template.replace(PLACEHOLDER, (_match, expression: string) => {
    for (const option of expression.split('||')) {
      const trimmed = option.trim();
      const literal = QUOTED.exec(trimmed);
      if (literal) return literal[1] ?? literal[2] ?? '';
      const text = inboundFieldText(readInboundField(payload, trimmed)).trim();
      if (text) return text;
    }
    return '';
  });
}

export interface InboundField {
  /** What a template names it by. */
  path: string;
  /** Its value as a template would put it in. */
  text: string;
}

/**
 * Every field a payload holds, by the path a template would name it with,
 * in the order it was posted: the panel's field picker, and the task's
 * description when the webhook has no template for one. A list of plain
 * values is one field; a list of objects is opened up by index.
 */
export function listInboundFields(
  payload: unknown,
  limit = Number.POSITIVE_INFINITY,
): InboundField[] {
  const fields: InboundField[] = [];
  const walk = (value: unknown, path: string, depth: number) => {
    if (fields.length >= limit) return;
    const opensUp =
      isRecord(value) &&
      depth < 6 &&
      !(Array.isArray(value) && value.every(isPrimitive)) &&
      Object.keys(value).length > 0;
    if (!opensUp) {
      if (path) fields.push({ path, text: inboundFieldText(value) });
      return;
    }
    for (const [key, inner] of Object.entries(value)) {
      walk(inner, path ? `${path}.${key}` : key, depth + 1);
      if (fields.length >= limit) return;
    }
  };
  walk(payload, '', 0);
  return fields;
}

/** A path as a placeholder, ready to drop into a template. */
export function inboundPlaceholder(path: string): string {
  return `{{ ${path} }}`;
}
