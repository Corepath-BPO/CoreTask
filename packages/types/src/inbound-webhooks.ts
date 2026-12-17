import type { InboundWebhookOutcome, InboundWebhookRepeat } from '@coretask/contracts';

/** Customize › Webhooks: a URL a tool posts to, each request a task in the project. */
export interface InboundWebhook {
  id: string;
  projectId: string;
  name: string;
  /** The full URL to give the tool. Anyone with it can add tasks here. */
  url: string;
  isActive: boolean;
  /** Where new tasks land; the project's first section when null. */
  sectionId: string | null;
  /** `{{ field }}` template for the task's name. */
  titleTemplate: string;
  /** Null: every field posted, one per line. */
  descriptionTemplate: string | null;
  /** What makes two requests about the same thing, e.g. `{{ contact_id }}`. Null: none. */
  keyTemplate: string | null;
  onRepeat: InboundWebhookRepeat;
  assigneeId: string | null;
  /** Due this many days after the request arrives; null for no due date. */
  dueInDays: number | null;
  receivedCount: number;
  lastReceivedAt: string | null;
  createdAt: string;
}

/** One request a webhook URL received, and what became of it. */
export interface InboundWebhookRequestRecord {
  id: string;
  outcome: InboundWebhookOutcome;
  /** Why no task was made; null otherwise. */
  reason: string | null;
  /** The task it made or found, while that task still exists. */
  taskId: string | null;
  /** What was posted, or as much of it as was kept. */
  payload: unknown;
  /** True when the request was too large to keep whole. */
  truncated: boolean;
  receivedAt: string;
}

export interface InboundWebhookDetail extends InboundWebhook {
  /** Newest first. */
  recent: InboundWebhookRequestRecord[];
}

export interface CreateInboundWebhookPayload {
  name: string;
  sectionId?: string | null;
  /** Empty or absent: the default, a name under the keys tools commonly use. */
  titleTemplate?: string;
  descriptionTemplate?: string | null;
  keyTemplate?: string | null;
  onRepeat?: InboundWebhookRepeat;
  assigneeId?: string | null;
  dueInDays?: number | null;
}

export interface UpdateInboundWebhookPayload extends Partial<CreateInboundWebhookPayload> {
  isActive?: boolean;
}

/** What the tool that posted is answered. */
export interface InboundWebhookReceipt {
  outcome: InboundWebhookOutcome;
  /** The task made, commented on, or found under the same key. */
  taskId: string | null;
}
