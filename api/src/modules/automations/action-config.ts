import { TaskPriority } from '@prisma/client';

/**
 * What an action's settings are called, and how to read them.
 *
 * The builder and the runner disagreed about the names for three actions: the
 * form wrote `statusDefinitionId`, `priorityDefinitionId` and `customFieldId`
 * while the runner read `status`, `priority` and `fieldId`. Nothing crossed the
 * gap, so "change the status" published cleanly, ran, and set the status to an
 * empty string — a failure with no error attached to it.
 *
 * The runner's spelling wins, for a reason beyond seniority: the value is a
 * status *id*, and an id here is legitimately either a definition's uuid or a
 * legacy enum name, because a workspace with no definitions of its own is
 * offered the enums. `statusDefinitionId` would therefore be a lie for half the
 * values it held, and a name that is wrong half the time is worse than a short
 * one. `statusColumns` reads either.
 */
export const LEGACY_ACTION_KEYS: Readonly<Record<string, string>> = {
  status: 'statusDefinitionId',
  priority: 'priorityDefinitionId',
  fieldId: 'customFieldId',
};

/**
 * An action's setting, under its own name or the one it used to have.
 *
 * Rules written before the names were reconciled are still in the database and
 * still running, so reading only the canonical key would break them at exactly
 * the moment this stopped being broken. The migration rewrites what it can
 * reach; this covers what it cannot — a draft in somebody's browser, a rule
 * restored from a backup, an integration posting the older shape.
 */
export function readActionId(
  configuration: Record<string, unknown>,
  key: 'status' | 'priority' | 'fieldId',
): string | null {
  const legacy = LEGACY_ACTION_KEYS[key];

  for (const candidate of legacy ? [key, legacy] : [key]) {
    const value = configuration[candidate];
    if (typeof value === 'string' && value.trim() !== '') return value;
  }

  return null;
}

/**
 * Which column a chosen priority belongs in: an enum name or a definition's
 * uuid, and each is refused by the other's column.
 */
export function priorityData(priorityId: string): {
  priority?: TaskPriority;
  priorityDefinitionId?: string;
} {
  if (priorityId in TaskPriority) return { priority: priorityId as TaskPriority };

  return { priorityDefinitionId: priorityId };
}
