import {
  OPERATORS_BY_KIND,
  operatorTakesList,
  operatorTakesValue,
  type FilterOperator,
} from '@coretask/contracts';
import type { ViewFilterCondition } from '@coretask/types';

import type { QueryableField } from './view-fields';

/** Where a field's filter starts: the first operator its kind offers, no value yet. */
export function startCondition(field: QueryableField): ViewFilterCondition {
  return { field: field.ref, operator: OPERATORS_BY_KIND[field.kind][0] as FilterOperator };
}

/**
 * Whether a condition says enough to filter by.
 *
 * The API refuses one that is still waiting for its value, so nothing else may
 * be saved or queried with. An empty list it would take, and match no task at
 * all, which is not what somebody who has yet to tick a choice is asking for.
 */
export function isFinished({ operator, value }: ViewFilterCondition): boolean {
  if (!operatorTakesValue(operator)) return true;
  if (operatorTakesList(operator)) return Array.isArray(value) && value.length > 0;
  return value !== undefined && value !== null && value !== '';
}

/** Compared by part: what the server saved comes back with its keys in another order. */
export function sameCondition(a: ViewFilterCondition, b: ViewFilterCondition): boolean {
  return (
    a.field === b.field &&
    a.operator === b.operator &&
    JSON.stringify(a.value ?? null) === JSON.stringify(b.value ?? null)
  );
}

export function sameConditions(
  a: readonly ViewFilterCondition[],
  b: readonly ViewFilterCondition[],
): boolean {
  return (
    a.length === b.length &&
    a.every((condition, at) => sameCondition(condition, b[at] as ViewFilterCondition))
  );
}
