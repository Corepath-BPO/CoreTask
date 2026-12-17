import { useCallback } from 'react';

import { scrollParent } from '../lib/scroll-parent';

/**
 * Kept clear below the element when the window itself scrolls. Inside a
 * scrolling page the page's own spacing below the pane is the gap.
 */
const BOTTOM_GAP = 16;

/**
 * How tall `pane` can be with the page around it not scrolling at all.
 *
 * Measured against the page that scrolls (the layout's `<main>`), counting
 * everything it lays out after the pane — margins, its bottom padding, a note
 * under the board. Aiming for the window's edge alone left the page a few
 * pixels to scroll, so a wheel over the toolbar moved the whole view, and the
 * scrollbar meant to sit at the bottom with it.
 */
function fittedHeight(pane: HTMLElement): number {
  const box = pane.getBoundingClientRect();
  const page = scrollParent(pane);

  // The page's content: the child of the scroller that holds the pane.
  let content: HTMLElement | null = pane;
  while (content && content.parentElement !== page) content = content.parentElement;

  if (!page || !content) return window.innerHeight - box.top - BOTTOM_GAP;

  const below = content.getBoundingClientRect().bottom - box.bottom;
  const top = box.top - page.getBoundingClientRect().top + page.scrollTop;
  return page.clientHeight - top - below;
}

/** A floor, so a short window leaves something usable rather than a sliver. */
const MIN_HEIGHT = 240;

/**
 * A callback ref that sizes a scrolling pane to reach the bottom of the window.
 *
 * For the views that scroll inside a pane of their own rather than moving the
 * page — the List's grid, the Board's row of columns. Letting the page scroll
 * instead puts the sideways scrollbar at the bottom of the *content*, so
 * reaching the right-hand columns of a long project meant first scrolling past
 * every task to find the bar. Sized to the window, the bar is always on screen
 * and whatever is pinned inside the pane (the List's column header, a Board
 * column's header and footer) stays put while the rest scrolls.
 *
 * `property` is what gets written: `maxHeight` for a pane that may be shorter
 * than the window when there is little in it (the List), `height` for one whose
 * children size themselves against it (the Board's columns, `max-h-full`).
 *
 * The height is written straight to the node rather than held in state: this
 * runs on every resize, and a state update per resize frame re-renders the
 * whole view for a number that only ever lands in one style property.
 *
 * A callback ref, not an effect watching some stand-in for "the pane exists
 * yet". Field metadata is cached for a minute, so arriving from another page
 * renders the view before the tasks finish loading — any dependency derived
 * from the data has already settled by the time the pane mounts, and the effect
 * never runs again to size it. A callback ref fires on the one event that
 * actually matters, which is the node appearing.
 */
export function useFitToWindow(property: 'height' | 'maxHeight') {
  return useCallback(
    (pane: HTMLElement | null) => {
      if (!pane) return;

      const fit = () => {
        const next = `${Math.max(MIN_HEIGHT, Math.floor(fittedHeight(pane)))}px`;

        /*
         * Written only when it actually changes.
         *
         * The observer watches the body, and this writes a height that can
         * change the body's — so an unconditional assignment feeds itself: set
         * height, body resizes, observer fires, set height again. It never
         * visibly settled, and anything positioned against the page (a
         * popover, a tooltip) was repositioned on every pass.
         */
        if (pane.style[property] !== next) pane.style[property] = next;
      };

      fit();
      window.addEventListener('resize', fit);

      /*
       * The pane's room changes when anything around it changes height — the
       * toolbar wrapping on a narrow window, the project header folding away
       * once the view is scrolled (the room the pane is meant to grow into),
       * a note appearing under the board.
       *
       * So watch what sits around it: the other children of the pane's parent
       * and of each of its ancestors. Never the ancestors themselves — the
       * height written here resizes them, and the observer would then be
       * chasing its own writes (and the browser reports a ResizeObserver loop).
       */
      const observer = new ResizeObserver(fit);
      observer.observe(document.body);
      for (
        let node: Element | null = pane;
        node && node !== document.body;
        node = node.parentElement
      ) {
        for (const sibling of node.parentElement?.children ?? []) {
          if (sibling !== node) observer.observe(sibling);
        }
      }

      return () => {
        window.removeEventListener('resize', fit);
        observer.disconnect();
      };
    },
    [property],
  );
}
