import { MAX_FILTERS_PER_VIEW } from '@coretask/contracts';
import type { ViewFilterCondition } from '@coretask/types';
import { useState } from 'react';

import { isFinished, sameConditions } from '../../lib/filter-conditions';

export interface FilterRowEntry {
  /** Holds a row to its controls while the rows around it come and go. */
  id: number;
  condition: ViewFilterCondition;
}

let lastId = 0;
const entryOf = (condition: ViewFilterCondition): FilterRowEntry => ({ id: ++lastId, condition });

const finishedOf = (rows: readonly FilterRowEntry[]) =>
  rows.map((row) => row.condition).filter(isFinished);

/**
 * The rows of the Filter menu, which are not quite the view's conditions.
 *
 * A row is a field before it is a filter: it has no value when it is added, nor
 * once its field changes. The view's settings are saved and queried with as they
 * stand and the API refuses a condition with no value, so a row stays here
 * until it is finished and only finished rows are handed on.
 *
 * `startWith` adds a row from outside — a column's "Filter" — once per object.
 */
export function useFilterRows({
  conditions,
  startWith,
  onChange,
}: {
  conditions: ViewFilterCondition[];
  startWith?: ViewFilterCondition | undefined;
  onChange: (conditions: ViewFilterCondition[]) => void;
}) {
  const [rows, setRows] = useState(() => conditions.map(entryOf));
  const [seen, setSeen] = useState(conditions);
  const [started, setStarted] = useState<ViewFilterCondition>();

  // The settings moved. Mostly that is a row's own change coming back; when it
  // is not — a chip, another view, a save that was refused — the rows follow
  // them, and one being filled in stays.
  let current = rows;
  if (conditions !== seen) {
    setSeen(conditions);
    if (!sameConditions(conditions, finishedOf(rows))) {
      current = [...conditions.map(entryOf), ...rows.filter((row) => !isFinished(row.condition))];
    }
  }
  if (startWith !== started) {
    setStarted(startWith);
    if (startWith && current.length < MAX_FILTERS_PER_VIEW) {
      current = [...current, entryOf(startWith)];
    }
  }
  if (current !== rows) setRows(current);

  const apply = (next: FilterRowEntry[]) => {
    setRows(next);
    const finished = finishedOf(next);
    if (!sameConditions(finished, conditions)) onChange(finished);
  };

  return {
    rows,
    add: (condition: ViewFilterCondition) => apply([...rows, entryOf(condition)]),
    change: (id: number, condition: ViewFilterCondition) =>
      apply(rows.map((row) => (row.id === id ? { id, condition } : row))),
    remove: (id: number) => apply(rows.filter((row) => row.id !== id)),
    /** Back to what the view filters by, without whatever was left unfinished. */
    reset: () => setRows(conditions.map(entryOf)),
    clear: () => setRows([]),
  };
}
