import {
  INBOUND_WEBHOOK_DESCRIPTION_TEMPLATE_MAX,
  INBOUND_WEBHOOK_KEY_TEMPLATE_MAX,
  INBOUND_WEBHOOK_MAX_DUE_DAYS,
  INBOUND_WEBHOOK_NAME_MAX,
  INBOUND_WEBHOOK_REPEATS,
  INBOUND_WEBHOOK_TITLE_TEMPLATE_MAX,
} from '@coretask/contracts';
import { z } from 'zod';

const template = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Must be at most ${max.toLocaleString('en-US')} characters.`);

const fields = {
  name: z
    .string()
    .trim()
    .min(1, 'Name the webhook — the tool that posts to it works well.')
    .max(INBOUND_WEBHOOK_NAME_MAX, `Must be at most ${INBOUND_WEBHOOK_NAME_MAX} characters.`),
  /** Null: the project's first section. */
  sectionId: z.uuid().nullable().optional(),
  /** Empty: the default title. */
  titleTemplate: template(INBOUND_WEBHOOK_TITLE_TEMPLATE_MAX).optional(),
  /** Empty or null: every field posted, one per line. */
  descriptionTemplate: template(INBOUND_WEBHOOK_DESCRIPTION_TEMPLATE_MAX).nullable().optional(),
  /** Empty or null: every request makes a task. */
  keyTemplate: template(INBOUND_WEBHOOK_KEY_TEMPLATE_MAX).nullable().optional(),
  onRepeat: z
    .enum(INBOUND_WEBHOOK_REPEATS as unknown as [string, ...string[]], 'Choose what a repeat does.')
    .optional(),
  assigneeId: z.uuid().nullable().optional(),
  dueInDays: z
    .number()
    .int('Use whole days.')
    .min(0, 'Use 0 for the day it arrives.')
    .max(INBOUND_WEBHOOK_MAX_DUE_DAYS, `Must be at most ${INBOUND_WEBHOOK_MAX_DUE_DAYS} days.`)
    .nullable()
    .optional(),
};

export const createInboundWebhookSchema = z.object(fields);
export type CreateInboundWebhookInput = z.input<typeof createInboundWebhookSchema>;

export const updateInboundWebhookSchema = z
  .object({ ...fields, name: fields.name.optional(), isActive: z.boolean().optional() })
  .refine((value) => Object.values(value).some((field) => field !== undefined), {
    message: 'Nothing to change.',
  });
export type UpdateInboundWebhookInput = z.input<typeof updateInboundWebhookSchema>;
