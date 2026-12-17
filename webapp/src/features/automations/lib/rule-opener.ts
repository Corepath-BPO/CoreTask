import { useRouter, type HistoryState } from '@tanstack/react-router';

/**
 * The page a rule was opened from, when that was not the Automations tab.
 *
 * A rule clicked under a section's lightning opens over the board it was
 * clicked on, and closing it should put the reader back on that board: not on
 * the rule list, where they would have to find their way back to where they
 * were. It rides in the history entry, as a drafted rule does, so a reload
 * keeps it, and a rule opened in a new tab has none and closes to the list.
 */
export interface RuleOpener {
  /** The opener's address, router-relative: path, search and hash. */
  href: string;
  /** Its place in the history, so closing can go Back to it rather than push a copy. */
  index: number;
}

/**
 * The opener a history entry carries, or undefined.
 *
 * Checked rather than trusted, as the draft is: the state outlives the build
 * that wrote it. Only an address inside the app counts, so a closing builder
 * can never be sent off the site by what an old entry happens to hold.
 */
export function readOpener(value: unknown): RuleOpener | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { href, index } = value as Record<string, unknown>;
  if (typeof href !== 'string' || !href.startsWith('/') || href.startsWith('//')) return undefined;
  if (typeof index !== 'number' || !Number.isInteger(index)) return undefined;

  // The same object back, not a copy: this is read through a selector, and a
  // fresh object on every read would re-render the builder on every one.
  return value as RuleOpener;
}

/**
 * The `state` of a navigation into a rule: from the entry being left, the one
 * being entered. A link's `state` takes it as it is.
 */
export type OpenedFrom = (previous: HistoryState & { __TSR_index?: number }) => HistoryState;

/**
 * For a move from one rule to another — saved, or replaced by a template —
 * where the page that opened the first is still the one to close back to.
 */
export const keepOpener: OpenedFrom = (previous) =>
  previous.ruleOpener ? { ruleOpener: previous.ruleOpener } : {};

/**
 * History state for a link that opens a rule from the current page.
 *
 * Read when the link is followed, not when it renders, so the popover does not
 * have to subscribe every section's header to the location to know it.
 */
export function useOpenedFromHere(): OpenedFrom {
  const router = useRouter();

  return (previous) => {
    const index = previous.__TSR_index;
    return typeof index === 'number'
      ? { ruleOpener: { href: router.state.location.href, index } }
      : {};
  };
}
