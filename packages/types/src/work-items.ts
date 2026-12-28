import type { TagRef } from './tags.js';
import type {
  CreatableWorkItemType,
  ProjectStatus,
  ProjectVisibility,
  TaskPriority,
  TaskStatus,
  TicketPriority,
  TicketSeverity,
  TicketStatus,
  TicketType,
  TaskRecurrence,
  TaskKind,
  ApprovalStatus,
} from '@coretask/contracts';

import type { PaginationMeta } from './api.js';
import type { Attachment } from './attachment.js';
import type { ProjectAccess, ProjectMemberPreview } from './project-members.js';
import type { WorkItemStateRef } from './project-work-item.js';

/** Minimal user projection embedded in list responses. */
export interface UserRef {
  id: string;
  name: string;
  email: string;
  avatarUrl: string | null;
  /**
   * True for the hidden account behind a workspace API key, so a task "created
   * by n8n" can be badged as such. Absent means a person.
   */
  isServiceAccount?: boolean;
}

export interface Project {
  id: string;
  workspaceId: string;
  name: string;
  key: string;
  description: string | null;
  status: ProjectStatus;
  color: string;
  /**
   * What the project's "+ Add" control creates without being asked.
   *
   * Only ever a type that can actually be created — a default the API would
   * refuse renders a button that fails on click.
   */
  defaultWorkItemType: CreatableWorkItemType;
  /** Who can open it. Private projects are visible to their members and the workspace's admins. */
  visibility: ProjectVisibility;
  leadId: string | null;
  /** The team that owns this project, or null when it belongs to nobody in particular. */
  teamId: string | null;
  startDate: string | null;
  dueDate: string | null;
  completedAt: string | null;
  /** Non-null means archived. Authoritative; `status` mirrors it for display. */
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectSummary extends Project {
  taskCount: number;
  completedTaskCount: number;
  sectionCount: number;
  lead: UserRef | null;
  team: ProjectTeamRef | null;
  memberCount: number;
  /** The first few members, admins first — enough for an avatar stack, never the full roster. */
  members: ProjectMemberPreview[];
  /** The caller's own standing in this project. Per reader, so never broadcast. */
  access: ProjectAccess;
}

/** Just enough of a team to render a badge without loading the whole thing. */
export interface ProjectTeamRef {
  id: string;
  name: string;
  color: string;
}

/** A project plus its ordered columns — what the board view loads. */
export interface ProjectDetail extends ProjectSummary {
  sections: Section[];
}

export interface CreateProjectPayload {
  name: string;
  /** Derived from the name when omitted. Unique within the workspace. */
  key?: string;
  description?: string;
  status?: ProjectStatus;
  color?: string;
  defaultWorkItemType?: CreatableWorkItemType;
  /** Defaults to PUBLIC. The creator becomes a project admin either way. */
  visibility?: ProjectVisibility;
  leadId?: string | null;
  teamId?: string | null;
  startDate?: string | null;
  dueDate?: string | null;
}

export interface UpdateProjectPayload {
  name?: string;
  description?: string | null;
  status?: ProjectStatus;
  color?: string;
  defaultWorkItemType?: CreatableWorkItemType;
  /** Only a project admin (or a workspace admin) may change this. */
  visibility?: ProjectVisibility;
  leadId?: string | null;
  teamId?: string | null;
  startDate?: string | null;
  dueDate?: string | null;
}

export interface Section {
  id: string;
  workspaceId: string;
  projectId: string;
  name: string;
  /** Fractional; only meaningful relative to sibling sections. */
  position: number;
  /**
   * Applied to a task moved into this section. Null means moving a card here
   * changes nothing but where it sits, which is the default.
   */
  defaultStatusId: string | null;
  taskCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateSectionPayload {
  name: string;
  /** Insert after this sibling. `null` places it first; omitted appends. */
  afterSectionId?: string | null;
  defaultStatusId?: string | null;
}

export interface UpdateSectionPayload {
  name?: string;
  defaultStatusId?: string | null;
}

export interface MoveSectionPayload {
  /** Sibling to sit after. `null` moves the section to the first position. */
  afterSectionId: string | null;
}

export interface Task {
  id: string;
  workspaceId: string;
  projectId: string | null;
  sectionId: string | null;
  parentTaskId: string | null;
  /** Set on a subtask of a ticket rather than of a task. */
  parentTicketId: string | null;
  /**
   * The task or ticket this is a subtask of, so a row can say whose it is.
   * Carried by the task list, where My Tasks mixes subtasks in with
   * top-level work; absent from responses that do not carry it.
   */
  parent?: { id: string; title: string } | null;
  /**
   * Who follows it, first to join first — Asana's "Collaborators". Carried by
   * the task list and a task's subtasks; absent from other responses.
   */
  collaborators?: UserRef[];
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  /**
   * The status and priority by the name and colour the project gave them,
   * where the two above are the built-in values they stand for. Carried by a
   * project's subtask rows; absent from other responses.
   */
  statusRef?: WorkItemStateRef;
  priorityRef?: WorkItemStateRef;
  /** Fractional; only meaningful relative to siblings in the same section. */
  position: number;
  /** The calendar date, at UTC midnight. Read the date part; never the clock. */
  startDate: string | null;
  /** The exact start instant when a time was chosen. Null means all day. */
  startAt: string | null;
  /** The calendar date, at UTC midnight. Read the date part; never the clock. */
  dueDate: string | null;
  /** The exact due instant when a time was chosen. Null means all day. */
  dueAt: string | null;
  completedAt: string | null;
  /** Non-null means archived. */
  archivedAt: string | null;
  estimatedMinutes: number | null;
  /** "Set to repeat" — completing the task creates the next one. Null for a one-off. */
  recurrence: TaskRecurrence | null;
  /** A plain task, a milestone or an approval. */
  kind: TaskKind;
  /** The decision on an approval; null for every other kind. */
  approvalStatus: ApprovalStatus | null;
  assigneeId: string | null;
  assignee: UserRef | null;
  /** The team responsible for the task, beside the person assigned to it. */
  teamId: string | null;
  team: ProjectTeamRef | null;
  createdById: string;
  subtaskCount: number;
  completedSubtaskCount: number;
  /** Live comments — soft-deleted ones are not counted. */
  commentCount: number;
  /** Confirmed uploads only. */
  attachmentCount: number;
  /** Its tags, alphabetical. */
  tags: TagRef[];
  createdAt: string;
  updatedAt: string;
}

/** A task plus the context a detail panel needs. */
export interface TaskDetail extends Task {
  subtasks: Task[];
  project: { id: string; name: string; key: string; color: string } | null;
  section: { id: string; name: string } | null;
  /** Multi-homing: the projects it is in besides its home, as the reader can see them. */
  otherProjects: TaskProjectMembership[];
  createdBy: UserRef | null;
  /** Set by "Mark as duplicate": the task this one repeats. */
  duplicateOf: { id: string; title: string } | null;
  /** The ticket this is a subtask of, for the link back to it. */
  parentTicket: { id: string; key: string; title: string } | null;
  /**
   * The tasks this is a subtask of, from the top-level task down to its
   * parent — subtasks nest to any depth. Empty for a top-level task; absent
   * from responses that do not carry it.
   */
  ancestors?: { id: string; title: string }[];
}

/** A project a task is in besides its home, with its section there. */
export interface TaskProjectMembership {
  project: { id: string; name: string; key: string; color: string };
  section: { id: string; name: string } | null;
}

export interface AddTaskToProjectPayload {
  projectId: string;
  /** That project's section; its first when left out. */
  sectionId?: string | null;
}

export interface CreateTaskPayload {
  title: string;
  description?: string;
  projectId?: string | null;
  sectionId?: string | null;
  parentTaskId?: string | null;
  /** A subtask of this ticket instead: it joins the ticket's project, in no section. */
  parentTicketId?: string | null;
  status?: TaskStatus;
  priority?: TaskPriority;
  assigneeId?: string | null;
  startDate?: string | null;
  /** Only meaningful with a `startDate`; the server clears it with the date. */
  startAt?: string | null;
  dueDate?: string | null;
  /** Only meaningful with a `dueDate`; the server clears it with the date. */
  dueAt?: string | null;
  estimatedMinutes?: number | null;
  /** A milestone or an approval rather than a plain task. */
  kind?: TaskKind;
  /** Insert after this sibling. `null` places it first; omitted appends. */
  afterTaskId?: string | null;
  /** Echoed on the broadcast, so the tab that wrote it knows the event is its own. */
  correlationId?: string;
}

export interface UpdateTaskPayload {
  title?: string;
  description?: string | null;
  status?: TaskStatus;
  priority?: TaskPriority;
  assigneeId?: string | null;
  /** The team responsible for the task; null clears it. */
  teamId?: string | null;
  startDate?: string | null;
  startAt?: string | null;
  dueDate?: string | null;
  dueAt?: string | null;
  estimatedMinutes?: number | null;
  /** "Set to repeat"; null stops the task repeating. */
  recurrence?: TaskRecurrence | null;
  /** Convert to a milestone, an approval, or back to a task. */
  kind?: TaskKind;
  /** Decide an approval. Only an approval takes one. */
  approvalStatus?: ApprovalStatus;
  /** Echoed on the broadcast, so the tab that wrote it knows the event is its own. */
  correlationId?: string;
}

export interface MoveTaskPayload {
  /** Destination column. `null` detaches the task from any section. */
  sectionId: string | null;
  /** Sibling to sit after within that column. `null` moves it to the top. */
  afterTaskId: string | null;
}

/** Rollup returned alongside a task list, computed over the whole filter. */
export interface TaskListSummary {
  total: number;
  completed: number;
  overdue: number;
  unassigned: number;
}

/** Pagination meta widened with the task rollup. */
export interface TaskListMeta extends PaginationMeta {
  summary: TaskListSummary;
}

export interface Ticket {
  id: string;
  workspaceId: string;
  projectId: string | null;
  /** Monotonic per workspace; the numeric half of `key`. */
  number: number;
  /** Human-readable key, e.g. `CORE-1001`. Stable for the ticket's lifetime. */
  key: string;
  title: string;
  description: string | null;
  type: TicketType;
  status: TicketStatus;
  priority: TicketPriority;
  severity: TicketSeverity;
  reporterId: string | null;
  reporter: UserRef | null;
  assigneeId: string | null;
  assignee: UserRef | null;
  dueDate: string | null;
  /** Derived from `status`; never set directly. */
  resolvedAt: string | null;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A ticket plus the context a detail panel needs. */
export interface TicketDetail extends Ticket {
  project: { id: string; name: string; key: string; color: string } | null;
}

export interface CreateTicketPayload {
  title: string;
  description?: string;
  projectId?: string | null;
  type?: TicketType;
  status?: TicketStatus;
  priority?: TicketPriority;
  severity?: TicketSeverity;
  assigneeId?: string | null;
  dueDate?: string | null;
}

export interface UpdateTicketPayload {
  title?: string;
  description?: string | null;
  projectId?: string | null;
  type?: TicketType;
  status?: TicketStatus;
  priority?: TicketPriority;
  severity?: TicketSeverity;
  assigneeId?: string | null;
  dueDate?: string | null;
}

/** Rollup returned alongside a ticket list, computed over the whole filter. */
export interface TicketListSummary {
  total: number;
  open: number;
  urgent: number;
  unassigned: number;
  resolved: number;
  overdue: number;
}

export interface TicketListMeta extends PaginationMeta {
  summary: TicketListSummary;
}

export interface Comment {
  id: string;
  workspaceId: string;
  body: string;
  /** Null when the author's account has since been removed. */
  author: UserRef | null;
  authorId: string;
  taskId: string | null;
  ticketId: string | null;
  /** Non-null once the body has been changed; the UI marks these "edited". */
  editedAt: string | null;
  /**
   * Members mentioned in `body`, resolved so the renderer can show a current
   * name rather than whatever the label said when it was typed.
   *
   * Derived from the body, not supplied by the client. A token naming someone
   * who has since left the workspace simply does not appear here — the renderer
   * falls back to the label.
   */
  mentions: UserRef[];
  /** Files posted with this comment. They belong to the item; the comment shows them. */
  attachments: Attachment[];
  likeCount: number;
  /** Whether the person reading it has liked it. */
  likedByMe: boolean;
  /** The first few people who liked it, for the tooltip. */
  likedBy: UserRef[];
  /** Non-null when pinned to the top of its thread. */
  pinnedAt: string | null;
  pinnedBy: UserRef | null;
  createdAt: string;
  updatedAt: string;
}

/** A thread page: the latest window, and how to ask for the one before it. */
export interface CommentListMeta extends PaginationMeta {
  /** True when older comments exist beyond this page. */
  hasEarlier: boolean;
  /** Pass back as `before` to load the page before this one. */
  earliestId: string | null;
  /** The pinned comment's id, if any — it rides in the first page whatever its age. */
  pinnedCommentId: string | null;
}

export interface CreateCommentPayload {
  /** Rich text — the same sanitised HTML a description holds. */
  body: string;
  /** Attachments already uploaded to the item by the author, to show under the comment. */
  attachmentIds?: string[];
}

export interface UpdateCommentPayload {
  body: string;
}

/** One line of a task's checklist. */
export interface TaskChecklistItem {
  id: string;
  title: string;
  position: number;
  completed: boolean;
  completedAt: string | null;
  completedBy: { id: string; name: string } | null;
}

/** A named list of things to tick off, on one task. */
export interface TaskChecklist {
  id: string;
  taskId: string;
  name: string;
  position: number;
  items: TaskChecklistItem[];
  createdBy: { id: string; name: string } | null;
  createdAt: string;
}

export interface CreateChecklistPayload {
  name: string;
  /** Items to start it with, in order. */
  items?: string[];
}

export interface UpdateChecklistPayload {
  name?: string;
  /** Where it sits among the task's checklists: lower comes first. */
  position?: number;
}

export interface UpdateChecklistItemPayload {
  title?: string;
  completed?: boolean;
  position?: number;
}
