/**
 * Field constraints and pagination defaults.
 *
 * The API (class-validator DTOs) and the web client (Zod schemas) both read
 * these constants, so validation rules cannot drift between the two layers.
 */

export const PASSWORD_MIN_LENGTH = 10;
/** How long a "forgot password" link works, and how often one may be sent to the same account. */
export const PASSWORD_RESET_TTL_MINUTES = 60;
export const PASSWORD_RESET_RESEND_SECONDS = 60;
/** How long a "confirm your e-mail address" link works, and how often one may be resent. */
export const EMAIL_VERIFICATION_TTL_HOURS = 72;
export const EMAIL_VERIFICATION_RESEND_SECONDS = 60;
export const PASSWORD_MAX_LENGTH = 128;

export const NAME_MIN_LENGTH = 1;
export const NAME_MAX_LENGTH = 120;

export const EMAIL_MAX_LENGTH = 254;

export const WORKSPACE_NAME_MIN_LENGTH = 2;
export const WORKSPACE_NAME_MAX_LENGTH = 80;
export const WORKSPACE_SLUG_MIN_LENGTH = 2;
export const WORKSPACE_SLUG_MAX_LENGTH = 40;
/** Lowercase alphanumerics separated by single hyphens. */
export const WORKSPACE_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const PROJECT_NAME_MIN_LENGTH = 2;
export const PROJECT_NAME_MAX_LENGTH = 120;
export const PROJECT_KEY_MIN_LENGTH = 2;
export const PROJECT_KEY_MAX_LENGTH = 8;
/** 2–8 uppercase letters/digits — the `CORE` in `CORE-1001`. */
export const PROJECT_KEY_PATTERN = /^[A-Z][A-Z0-9]{1,7}$/;
/** `#RGB`, `#RRGGBB` or `#RRGGBBAA`. */
export const HEX_COLOR_PATTERN = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
/** Offered in the project form; any valid hex colour is accepted by the API. */
export const PROJECT_COLORS: readonly string[] = [
  '#6366F1',
  '#0EA5E9',
  '#10B981',
  '#F59E0B',
  '#EF4444',
  '#EC4899',
  '#8B5CF6',
  '#14B8A6',
];

/** How many members a project summary carries for its avatar stack; the count says the rest. */
export const PROJECT_MEMBER_PREVIEW_LIMIT = 5;

export const TEAM_NAME_MIN_LENGTH = 2;
export const TEAM_NAME_MAX_LENGTH = 80;
/** A workspace cannot have an unbounded number of groupings. */
export const MAX_TEAMS_PER_WORKSPACE = 100;

export const SECTION_NAME_MIN_LENGTH = 1;
export const SECTION_NAME_MAX_LENGTH = 120;
/** Created with every new project so a board is usable immediately. */
export const DEFAULT_SECTION_NAMES: readonly string[] = [
  'Backlog',
  'In Progress',
  'In Review',
  'Done',
];
/** A project cannot hold an unbounded number of columns. */
export const MAX_SECTIONS_PER_PROJECT = 50;

export const DESCRIPTION_MAX_LENGTH = 10_000;
/**
 * Task and ticket descriptions are stored as sanitised HTML — see
 * docs/architecture/task-dates-and-rich-text.md — and markup costs characters,
 * so they get twice the room a plain-text description does.
 */
export const RICH_TEXT_MAX_LENGTH = 20_000;

export const COMMENT_MIN_LENGTH = 1;
/** Comments are rich text, stored the same way descriptions are, so they share the room. */
export const COMMENT_MAX_LENGTH = RICH_TEXT_MAX_LENGTH;
/** A thread loads in one request up to this many; beyond it, paging kicks in. */
export const COMMENT_PAGE_LIMIT = 50;
/** Files posted with one comment. The item's own cap still applies on top. */
export const MAX_ATTACHMENTS_PER_COMMENT = 10;
/** How many likers a comment names; the count says the rest. */
export const COMMENT_LIKERS_PREVIEW = 12;
/** A notification body is a line, not a page. */
export const NOTIFICATION_BODY_LENGTH = 280;

export const TASK_TITLE_MIN_LENGTH = 1;
export const TASK_TITLE_MAX_LENGTH = 500;
/** Guards against a typo in a time field turning into a nonsense estimate. */
export const TASK_MAX_ESTIMATED_MINUTES = 60 * 24 * 365;
/**
 * Ceiling on how many tasks the board loads per project in one request.
 *
 * A board is a direct-manipulation surface, not a report — beyond this the list
 * views and filters are the right tool, and the client shows how many were
 * withheld rather than silently truncating.
 */
export const BOARD_TASK_LIMIT = 500;

export const TICKET_TITLE_MIN_LENGTH = 1;
export const TICKET_TITLE_MAX_LENGTH = 500;
/** `CORE-1001` — the workspace prefix, a hyphen, then the per-workspace number. */
export const TICKET_KEY_PATTERN = /^[A-Z][A-Z0-9]{1,7}-\d+$/;
/** Ticket numbering starts above this, so the first key is `PREFIX-1001`. */
export const TICKET_NUMBER_START = 1000;

/** How many entries the dashboard's activity feed and inbox request. */
export const ACTIVITY_FEED_LIMIT = 20;
export const ACTIVITY_FEED_MAX_LIMIT = 100;
/** One page of a task's or ticket's own stories. */
export const ITEM_ACTIVITY_PAGE_LIMIT = 100;

/** Ceiling per request when adding collaborators to an item. */
export const MAX_FOLLOWERS_PER_ADD = 50;

/** A formula is an expression, not a program. */
export const FORMULA_MAX_LENGTH = 500;
/** How deep formulas may refer to other formulas. */
export const FORMULA_MAX_DEPTH = 5;
export const FORMULA_MAX_REFERENCES = 20;
/** A rating field's star count. */
export const RATING_MIN_STARS = 3;
export const RATING_MAX_STARS = 10;
export const RATING_DEFAULT_STARS = 5;
/** A unit label beside a number: "pts", "hrs", "kg". */
export const UNIT_LABEL_MAX_LENGTH = 12;
/** How many custom fields one bulk edit may set at once. */
export const BULK_FIELD_VALUE_LIMIT = 10;
export const NOTIFICATION_FEED_LIMIT = 30;
export const NOTIFICATION_FEED_MAX_LIMIT = 100;

/**
 * Gap between adjacent `position` values when a list is (re)numbered.
 *
 * Fractional ordering inserts at the midpoint of its neighbours, so a large
 * initial gap buys many insertions before the values need rebalancing.
 */
export const POSITION_STEP = 1_000;
/**
 * Below this gap, midpoint insertion is close enough to double precision limits
 * that the list is renumbered instead. See `api/src/common/utils/position.util.ts`.
 */
export const POSITION_MIN_GAP = 0.000_001;

/**
 * How long an invitation link stays valid.
 *
 * Long enough to survive a holiday, short enough that a forwarded or leaked
 * mailbox does not grant access indefinitely.
 */
export const INVITATION_EXPIRY_DAYS = 7;
/** Entropy in the invitation token, before base64url encoding. */
export const INVITATION_TOKEN_BYTES = 32;
/** A workspace cannot have an unbounded number of offers outstanding. */
export const MAX_PENDING_INVITATIONS = 200;
/** How many people one "Resend invites" may reach: members and invitations together. */
export const MAX_RESEND_INVITES = 200;

export const PAGINATION_DEFAULT_PAGE = 1;
export const PAGINATION_DEFAULT_LIMIT = 20;
export const PAGINATION_MAX_LIMIT = 100;
/** How many runs a rule's history shows at a time. */
export const AUTOMATION_EXECUTIONS_PAGE_SIZE = 25;

/** Header carrying the per-request correlation id, echoed on every response. */
export const REQUEST_ID_HEADER = 'x-request-id';

/** Name of the HTTP-only cookie carrying the rotating refresh token. */
export const REFRESH_TOKEN_COOKIE = 'coretask_rt';

/** How long a presigned upload or download URL stays valid. */
export const UPLOAD_URL_TTL_SECONDS = 300;
export const DOWNLOAD_URL_TTL_SECONDS = 300;

/**
 * How long an unconfirmed upload is left alone before the sweeper removes it.
 *
 * Comfortably longer than the URL's own lifetime, so a slow upload that is still
 * legitimately in flight is never swept out from under itself.
 */
export const PENDING_UPLOAD_TTL_MINUTES = 60;

export const MAX_ATTACHMENTS_PER_ITEM = 25;

/**
 * The attachment types a description may show inline.
 *
 * Raster images only. An SVG is an accepted upload, but rendered from the
 * storage origin it can carry script — it stays a download, never a picture.
 */
export const INLINE_IMAGE_MIME_TYPES: readonly string[] = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
];

/** Shown as text by the file viewer, and always served as plain text. */
export const INLINE_TEXT_MIME_TYPES: readonly string[] = [
  'text/plain',
  'text/csv',
  'text/markdown',
  'application/json',
];

/**
 * Every attachment type a browser may open in place: pictures, PDFs, videos and
 * text. SVG is left out for the reason above, and Office files and archives
 * because no browser can draw them; those stay downloads.
 */
export const INLINE_VIEW_MIME_TYPES: readonly string[] = [
  ...INLINE_IMAGE_MIME_TYPES,
  ...INLINE_TEXT_MIME_TYPES,
  'application/pdf',
  'video/mp4',
  'video/webm',
  'video/quicktime',
];
export const FILENAME_MAX_LENGTH = 255;

/** Upload guardrails enforced by the storage integration. */
export const ALLOWED_UPLOAD_MIME_TYPES: readonly string[] = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/svg+xml',
  'application/pdf',
  'text/plain',
  'text/csv',
  'text/markdown',
  'application/json',
  'application/zip',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  // Screen recordings and walkthroughs.
  'video/mp4',
  'video/webm',
  'video/quicktime',
];

/** Top-bar search: how long a query may be, and how many hits per kind. */
export const SEARCH_QUERY_MAX_LENGTH = 100;
export const SEARCH_DEFAULT_LIMIT = 6;
export const SEARCH_MAX_LIMIT = 20;

/** Asana caps a task's dependencies; past this a plan is a web, not a sequence. */
export const MAX_DEPENDENCIES_PER_TASK = 30;

/** How many projects one person can star; past this the sidebar stops being a shortlist. */
export const MAX_STARRED_PROJECTS = 50;

/** How many projects one person's Browse projects order can hold — far past any workspace's list. */
export const MAX_PROJECT_ORDER = 2000;

/** Portfolios: a name like a project's, and room for a programme of work. */
export const PORTFOLIO_NAME_MAX = 120;
export const PORTFOLIO_DESCRIPTION_MAX = 2_000;
export const MAX_PORTFOLIO_PROJECTS = 200;

/** Multi-homing: how many projects besides its home one task may be in. */
export const MAX_TASK_EXTRA_PROJECTS = 20;

/**
 * Workload capacity: how much open work a person should carry in a portfolio,
 * counted in its measure — open tasks, or the hours their estimates add up to.
 */
export const PortfolioWorkloadMeasure = {
  TASKS: 'TASKS',
  HOURS: 'HOURS',
} as const;
export type PortfolioWorkloadMeasure =
  (typeof PortfolioWorkloadMeasure)[keyof typeof PortfolioWorkloadMeasure];
export const PORTFOLIO_WORKLOAD_MEASURES = Object.values(PortfolioWorkloadMeasure);
export const PORTFOLIO_CAPACITY_MAX = 1_000;

/** Task templates: a menu-length name, and a checklist's worth of subtasks. */
export const TASK_TEMPLATE_NAME_MAX = 120;
export const MAX_TASK_TEMPLATES_PER_PROJECT = 50;
export const MAX_TEMPLATE_SUBTASKS = 20;

/** Key resources on a project's Overview. */
export const MAX_PROJECT_RESOURCES = 20;
export const PROJECT_RESOURCE_TITLE_MAX = 120;
