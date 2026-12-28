import type { WorkItemStateRef } from '@coretask/types';

import { SemanticBadge } from '@/features/colors/components/semantic-badge';

import { isNoPriority } from '../lib/state-choices';

/**
 * A task's status by the name and colour the project gave it.
 *
 * `TaskStatusBadge` draws the built-in values, which are all a ticket or a
 * task outside a project has. A name somebody typed can be any length, so this
 * one cuts it short rather than pushing its cell wider.
 */
export function StateBadge({ state }: { state: WorkItemStateRef }) {
  return (
    <SemanticBadge
      color={{ colorToken: state.colorToken, customColor: null }}
      className="max-w-full"
    >
      <span className="min-w-0 truncate" title={state.name}>
        {state.name}
      </span>
    </SemanticBadge>
  );
}

/** How a picker words having no priority. */
export function NoPriority() {
  return <span className="text-muted-foreground">No priority</span>;
}

/** A priority the same way; `none` is what to draw where there is no priority. */
export function PriorityStateBadge({
  state,
  none = null,
}: {
  state: WorkItemStateRef;
  none?: React.ReactNode;
}) {
  return isNoPriority(state) ? none : <StateBadge state={state} />;
}
