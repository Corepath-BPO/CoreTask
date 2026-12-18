import { AppException } from '../../../common/exceptions/app.exception';

/** Where a page stopped: the last row on it, and how many rows came before its end. */
export interface WorkItemCursor {
  rank: number;
  id: string;
}

const PATTERN = /^(\d{1,9})\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/**
 * Both the row and its rank, because neither is enough alone.
 *
 * The rank on its own skips a row whenever one before it is deleted between two
 * pages. The row on its own leaves nowhere to go on from when it is the one
 * deleted. See `WorkItemOrderRepository.orderIds` for how they are combined.
 */
export function encodeWorkItemCursor({ rank, id }: WorkItemCursor): string {
  return `${rank}.${id}`;
}

export function decodeWorkItemCursor(value: string | null | undefined): WorkItemCursor | null {
  if (!value) return null;

  const match = PATTERN.exec(value);
  const rank = Number(match?.[1]);
  if (!match?.[2] || rank < 1) {
    throw AppException.badRequest('BAD_REQUEST', 'That cursor did not come from this list.');
  }
  return { rank, id: match[2] };
}
