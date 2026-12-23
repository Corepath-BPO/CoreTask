import {
  AlignLeft,
  Bell,
  Calendar,
  CalendarClock,
  CalendarOff,
  CalendarPlus,
  CircleCheck,
  CircleChevronDown,
  CircleDot,
  CircleSlash,
  Hash,
  ClipboardList,
  FilePlus,
  Flag,
  FolderInput,
  FolderOutput,
  FolderSymlink,
  ListChecks,
  ListPlus,
  ListTree,
  Mail,
  MessageSquare,
  MessageSquarePlus,
  MessageSquareText,
  MoveRight,
  Paperclip,
  PencilLine,
  ShieldCheck,
  Shapes,
  SlidersHorizontal,
  Sparkles,
  Ticket,
  TicketCheck,
  Timer,
  Type,
  UserMinus,
  UserPen,
  UserPlus,
  Users,
  Webhook,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { createElement, type ReactNode } from 'react';

/**
 * A glyph per entry in the catalogue.
 *
 * Held here rather than fetched: `AutomationCatalogEntry` carries no icon, and
 * it should not — an icon is a decision about this interface, and a name sent
 * over the wire would tie the API to whichever icon set the client happens to
 * use. Keyed by subtype so the server owns *what* is offered and the client owns
 * what it looks like.
 *
 * The glyph is decoration and never the only signal: every row carries its label
 * beside it, because a column of small grey shapes is not a list anybody can
 * read.
 *
 * Elements rather than components, built once here. Looking a component up by
 * subtype and rendering it means declaring a component inside a render, which
 * remounts it — and its state, had it any — on every keystroke typed into the
 * search box above the list.
 */
const glyph = (Icon: LucideIcon): ReactNode => createElement(Icon, { className: 'size-4' });

const BY_SUBTYPE: Record<string, ReactNode> = {
  /* Triggers. */
  TASK_CREATED: glyph(FilePlus),
  TASK_UPDATED: glyph(PencilLine),
  TASK_MOVED_TO_SECTION: glyph(MoveRight),
  TASK_STATUS_CHANGED: glyph(CircleDot),
  TASK_PRIORITY_CHANGED: glyph(Flag),
  TASK_ASSIGNED: glyph(UserPlus),
  TASK_COMPLETED: glyph(CircleCheck),
  COMMENT_ADDED: glyph(MessageSquare),
  CUSTOM_FIELD_CHANGED: glyph(SlidersHorizontal),
  TICKET_CREATED: glyph(Ticket),
  TICKET_STATUS_CHANGED: glyph(TicketCheck),

  /* Triggers the engine has no event for, greyed with their reason. */
  RUN_MANUALLY: glyph(Zap),
  SCHEDULED_TIME: glyph(Timer),
  TASK_TYPE_CHANGED: glyph(Shapes),
  TASK_TITLE_CHANGED: glyph(Type),
  TASK_DESCRIPTION_CHANGED: glyph(AlignLeft),
  TASK_ESTIMATE_CHANGED: glyph(Hash),
  TASK_DUE_DATE_CHANGED: glyph(CalendarClock),
  DUE_DATE_APPROACHING: glyph(CalendarClock),
  TASK_OVERDUE: glyph(CalendarOff),
  TASK_START_DATE_CHANGED: glyph(CalendarPlus),
  START_DATE_APPROACHING: glyph(CalendarPlus),
  START_DATE_PASSED: glyph(CalendarOff),
  CUSTOM_DATE_APPROACHING: glyph(CalendarClock),
  CUSTOM_DATE_PASSED: glyph(CalendarOff),
  APPROVAL_STATUS_CHANGED: glyph(ShieldCheck),
  TASK_NO_LONGER_BLOCKED: glyph(CircleSlash),
  ATTACHMENT_ADDED: glyph(Paperclip),
  COLLABORATOR_ADDED: glyph(Users),
  // Generated per field, so keyed by the half before the colon — the same
  // fallback the condition side's `customField` uses.
  customFieldTrigger: glyph(SlidersHorizontal),

  /* Actions the engine performs. */
  ASSIGN_USER: glyph(UserPlus),
  UNASSIGN_USER: glyph(UserMinus),
  MOVE_TO_SECTION: glyph(MoveRight),
  MOVE_TO_PROJECT: glyph(FolderInput),
  UPDATE_STATUS: glyph(CircleDot),
  UPDATE_PRIORITY: glyph(Flag),
  SET_DUE_DATE: glyph(CalendarClock),
  CLEAR_DUE_DATE: glyph(CalendarOff),
  SET_START_DATE: glyph(CalendarPlus),
  CLEAR_START_DATE: glyph(CalendarOff),
  SET_ESTIMATE: glyph(Hash),
  SET_CUSTOM_FIELD: glyph(SlidersHorizontal),
  ADD_COMMENT: glyph(MessageSquarePlus),
  SEND_IN_APP_NOTIFICATION: glyph(Bell),
  CREATE_SUBTASK: glyph(ListPlus),
  SEND_WEBHOOK: glyph(Webhook),

  /*
   * Conditions, keyed by the field they check.
   *
   * The subtype of a condition row is the field key the runner reads, so these
   * collide with nothing above — `MOVE_TO_SECTION` is an action and `sectionId`
   * is the check about the same thing, and they are separate rows in separate
   * lists. Without them every row in the condition catalogue fell to the
   * lightning bolt, and thirty identical glyphs down a list is a column of
   * decoration that makes the list harder to read rather than easier.
   */
  sectionId: glyph(MoveRight),
  status: glyph(CircleDot),
  priority: glyph(Flag),
  assigneeId: glyph(UserPlus),
  createdById: glyph(UserPen),
  title: glyph(Type),
  description: glyph(AlignLeft),
  dueDate: glyph(CalendarClock),
  startDate: glyph(CalendarPlus),
  completed: glyph(CircleCheck),
  estimatedMinutes: glyph(Hash),
  createdAt: glyph(Calendar),
  completedAt: glyph(CircleCheck),
  // Generated per field, so keyed by the half before the colon — the same
  // fallback `catalogueIcon` already applies to the action side.
  customField: glyph(SlidersHorizontal),

  // "Create conditional check with AI", keyed by the field it stores.
  'ai.check': glyph(Sparkles),

  /* Conditions declared but not checkable, greyed with their reason. */
  ADDED_BY_FORM: glyph(ClipboardList),
  ADDED_BY_EMAIL: glyph(Mail),
  TASK_TYPE: glyph(Shapes),
  'ticket.type': glyph(Ticket),
  'ticket.priority': glyph(Ticket),
  'ticket.severity': glyph(Ticket),
  'ticket.status': glyph(TicketCheck),
  'ticket.assignee': glyph(Ticket),
  APPROVAL_STATUS: glyph(ShieldCheck),
  NO_LONGER_BLOCKED: glyph(CircleSlash),
  IN_ANY_PROJECT: glyph(FolderSymlink),
  IS_SUBTASK: glyph(ListTree),
  HAS_ATTACHMENT: glyph(Paperclip),
  HAS_COMMENT: glyph(MessageSquare),

  /*
   * Declared but not executable, and shown disabled rather than hidden — so
   * they need a glyph as much as the others do. A row that is greyed *and*
   * missing its icon reads as a rendering fault rather than as a decision.
   */
  SEND_EMAIL: glyph(Mail),
  SEND_SMS: glyph(MessageSquareText),
  DELAY: glyph(Timer),
  CREATE_CHECKLIST: glyph(ListChecks),
  ASSIGN_TEAM: glyph(Users),
  REMOVE_FROM_PROJECT: glyph(FolderOutput),
  CONVERT_TO_PROJECT: glyph(FolderSymlink),
  AI_ACTION: glyph(Sparkles),
  AI_DRAFT_UPDATE: glyph(Sparkles),
  SET_COMPLETION: glyph(CircleCheck),
  SET_TICKET_STATUS: glyph(TicketCheck),
  SET_TICKET_PRIORITY: glyph(Ticket),
  SET_TASK_TYPE: glyph(Shapes),
  SET_TASK_NAME: glyph(Type),
  SET_TASK_DESCRIPTION: glyph(AlignLeft),
  CREATE_TASK: glyph(FilePlus),
  CREATE_APPROVALS: glyph(ShieldCheck),
  ADD_REMOVE_COLLABORATORS: glyph(Users),
};

/**
 * The generated rows' glyphs, by what the field holds rather than what it is.
 *
 * Twenty rows all wearing the sliders icon is a column of decoration; the type
 * is the one thing that tells "Started is…" apart from "Status is…" before the
 * words are read, and it is the same signal the field editor uses. Keyed by
 * `ConditionValueType`, which every condition entry carries.
 */
const BY_VALUE_TYPE: Record<string, ReactNode> = {
  SINGLE_SELECT: glyph(CircleChevronDown),
  MULTI_SELECT: glyph(ListChecks),
  DATE: glyph(Calendar),
  TEXT: glyph(Type),
  NUMBER: glyph(Hash),
  CHECKBOX: glyph(CircleCheck),
  PEOPLE: glyph(Users),
};

/**
 * The glyph for one entry.
 *
 * The subtype is tried whole and then up to its first colon, because the
 * per-field entries are generated by the server and name the field they came
 * from — `SET_CUSTOM_FIELD:019fc8…` should look like setting a custom field,
 * not like something the map has never heard of. A generated condition row
 * shows its field's own type instead of the generic sliders, when the entry
 * says what that type is.
 */
export function catalogueIcon(subtype: string, valueType?: string): ReactNode {
  if (subtype.startsWith('customField:') && valueType && BY_VALUE_TYPE[valueType]) {
    return BY_VALUE_TYPE[valueType];
  }

  return BY_SUBTYPE[subtype] ?? BY_SUBTYPE[subtype.split(':')[0] ?? ''] ?? glyph(Zap);
}
