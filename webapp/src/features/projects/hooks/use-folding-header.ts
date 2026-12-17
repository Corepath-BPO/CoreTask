import { useCallback, useRef, useState } from 'react';

import { scrollParent } from '../lib/scroll-parent';

/** How far a view scrolls, past where the header sticks, before the header folds. */
export const FOLD_AFTER = 24;

/** Back within this much of the top, the header unfolds. */
export const UNFOLD_AT = 4;

export interface ScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

/**
 * Whether the header should be folded after its view scrolled to `metrics`.
 *
 * Folding moves things, so two guards keep it from undoing itself:
 *
 * - It needs room to spare. Folding gives the view more height — the list's
 *   pane grows, a page loses the header's lost height — and on a view that
 *   barely overflows, that pulls the scroll back to the top, which unfolds
 *   the header, which takes the height back, and so on with every scroll.
 *   With more left below than the whole header, the scroll stays put.
 * - On a page that scrolls the header along with it, it waits until the page
 *   has scrolled past the header itself. The browser keeps what is on screen
 *   still as the header shrinks above it (scroll anchoring) by scrolling back
 *   up by as much — so folding any earlier would land back near the top.
 *
 * Folded, it stays folded until the view comes back to the top: reading back
 * up a long list should not make the header jump in and out.
 */
export function shouldFold(
  folded: boolean,
  metrics: ScrollMetrics,
  headerHeight: number,
  holdsHeader: boolean,
): boolean {
  const { scrollTop, scrollHeight, clientHeight } = metrics;

  if (scrollTop <= UNFOLD_AT) return false;
  if (folded) return true;

  const foldAfter = holdsHeader ? headerHeight + FOLD_AFTER : FOLD_AFTER;
  const room = scrollHeight - clientHeight - scrollTop;

  return scrollTop > foldAfter && room > headerHeight;
}

/**
 * Folds a sticky page header out of the way while its view is scrolled.
 *
 * Views scroll in different places: the list scrolls a pane of its own, the
 * board and most other tabs scroll the page. So it listens to both — the page
 * that holds the header, and (in the capture phase, since scroll events do
 * not bubble) anything scrolled inside the view's region. Whichever scrolled
 * last decides.
 *
 * Only vertical scrolling counts. The board's lanes and the timeline scroll
 * sideways, and moving along them should not fold or unfold anything.
 *
 * `resetKey` unfolds the header when it changes: a new tab starts at its own
 * top, so the header it opens under should be whole.
 *
 * `stuck` says whether the page has scrolled the view in under the header, so
 * the header can draw an edge only while it actually covers something.
 */
export function useFoldingHeader(resetKey: string) {
  const headerRef = useRef<HTMLElement | null>(null);
  const [folded, setFolded] = useState(false);
  const [stuck, setStuck] = useState(false);

  // Adjusted during render rather than in an effect, so the new tab never
  // paints a frame under the old tab's folded header.
  const [foldedFor, setFoldedFor] = useState(resetKey);
  if (foldedFor !== resetKey) {
    setFoldedFor(resetKey);
    setFolded(false);
  }

  /** Callback ref for the element the views render into. */
  const regionRef = useCallback((region: HTMLElement | null) => {
    if (!region) return;

    const page = scrollParent(region);
    /** The last vertical position seen for each scroller, to skip sideways scrolls. */
    const seen = new WeakMap<Element, number>();

    const onScroll = (event: Event) => {
      const scroller = event.target;
      const header = headerRef.current;
      if (!(scroller instanceof HTMLElement) || !header) return;

      const top = scroller.scrollTop;
      if ((seen.get(scroller) ?? 0) === top) return;
      seen.set(scroller, top);

      // Measured now, not inside the updater, which may run after more scrolling.
      const metrics = {
        scrollTop: top,
        scrollHeight: scroller.scrollHeight,
        clientHeight: scroller.clientHeight,
      };
      const headerHeight = header.offsetHeight;
      const holdsHeader = scroller.contains(header);
      setFolded((current) => shouldFold(current, metrics, headerHeight, holdsHeader));

      if (holdsHeader) {
        // Pinned flush to the top of the page's scroll area, with the page moved.
        const pinned =
          header.getBoundingClientRect().top - scroller.getBoundingClientRect().top < 1;
        setStuck(top > 0 && pinned);
      }
    };

    region.addEventListener('scroll', onScroll, { capture: true, passive: true });
    page?.addEventListener('scroll', onScroll, { passive: true });

    return () => {
      region.removeEventListener('scroll', onScroll, { capture: true });
      page?.removeEventListener('scroll', onScroll);
    };
  }, []);

  return { folded, stuck, headerRef, regionRef };
}
