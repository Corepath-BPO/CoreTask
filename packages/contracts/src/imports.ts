/**
 * Imports from other tools. Mirrors the Prisma enums of the same names; the
 * API's enum-parity test keeps the two in step.
 */

/** The tool an import read from. */
export const ImportSource = { ASANA: 'ASANA' } as const;
export type ImportSource = (typeof ImportSource)[keyof typeof ImportSource];
export const IMPORT_SOURCES = Object.values(ImportSource);

/** Where a run is. PARTIAL finished with records it could not bring across. */
export const ImportRunStatus = {
  QUEUED: 'QUEUED',
  RUNNING: 'RUNNING',
  SUCCEEDED: 'SUCCEEDED',
  PARTIAL: 'PARTIAL',
  FAILED: 'FAILED',
} as const;
export type ImportRunStatus = (typeof ImportRunStatus)[keyof typeof ImportRunStatus];
export const IMPORT_RUN_STATUSES = Object.values(ImportRunStatus);

/** A change on its way from CoreTask to Asana: what it does there. */
export const AsanaWriteBackKind = {
  CREATE_TASK: 'CREATE_TASK',
  UPDATE_TASK: 'UPDATE_TASK',
  MOVE_TASK: 'MOVE_TASK',
  ADD_COMMENT: 'ADD_COMMENT',
  ADD_ATTACHMENT: 'ADD_ATTACHMENT',
  ARCHIVE_TASK: 'ARCHIVE_TASK',
} as const;
export type AsanaWriteBackKind = (typeof AsanaWriteBackKind)[keyof typeof AsanaWriteBackKind];
export const ASANA_WRITE_BACK_KINDS = Object.values(AsanaWriteBackKind);

/**
 * What became of a change on its way to Asana. CONFLICT: someone changed the
 * same field in Asana first, and Asana's value stays. DISMISSED: put aside.
 */
export const AsanaWriteBackStatus = {
  PENDING: 'PENDING',
  SENDING: 'SENDING',
  SENT: 'SENT',
  SKIPPED: 'SKIPPED',
  CONFLICT: 'CONFLICT',
  FAILED: 'FAILED',
  DISMISSED: 'DISMISSED',
} as const;
export type AsanaWriteBackStatus = (typeof AsanaWriteBackStatus)[keyof typeof AsanaWriteBackStatus];
export const ASANA_WRITE_BACK_STATUSES = Object.values(AsanaWriteBackStatus);
