import { useCallback, useLayoutEffect, useRef, useState } from 'react';

/** The one-row template's column gap (1rem, in `globals.css`), twice over. */
export const ONE_ROW_GAPS = 2 * 16;

export interface RowWidths {
  title: number;
  tabs: number;
  actions: number;
  available: number;
}

/** True when the name, every tab and the actions fit side by side. */
export function fitsOneRow({ title, tabs, actions, available }: RowWidths): boolean {
  return title + tabs + actions + ONE_ROW_GAPS <= available;
}

/**
 * What each piece of the folded header needs, measured so that the answer is
 * the same whichever layout is showing. On its own row the title is stretched
 * across the width and the tab row scrolls only when it must, so neither box
 * says what it needs: the title is measured to its last visible child, and the
 * tabs from the first tab to the last.
 */
export function measureRow(grid: HTMLElement): RowWidths | null {
  const title = grid.querySelector<HTMLElement>('[data-head-area="title"]');
  const actions = grid.querySelector<HTMLElement>('[data-head-area="actions"]');
  const tabs = grid.querySelectorAll<HTMLElement>('[role="tab"]');
  if (!title || !actions || tabs.length === 0) return null;

  const titleLeft = title.getBoundingClientRect().left;
  let titleRight = titleLeft;
  for (const child of Array.from(title.children)) {
    const box = child.getBoundingClientRect();
    if (box.width > 0) titleRight = Math.max(titleRight, box.right);
  }

  return {
    title: titleRight - titleLeft,
    tabs:
      tabs[tabs.length - 1].getBoundingClientRect().right - tabs[0].getBoundingClientRect().left,
    actions: actions.getBoundingClientRect().width,
    available: grid.clientWidth,
  };
}

/**
 * Whether the folded header can be one slim bar, with the tabs between the
 * project's name and its actions, or must keep the tabs on a row of their own.
 *
 * Measured rather than set by a width breakpoint, because what has to fit
 * varies: thirteen tabs, a name of any length, a status, and Join or Share.
 * Squeezed into one row anyway, the tabs would scroll with the last few cut
 * off, and nothing would say they were there.
 *
 * Measured only while folded, since the full header is drawn larger. Again
 * after every render of the page, which is when the name, status or actions
 * change, and when the bar's width changes, with the window or the sidebar.
 */
export function useOneRowFit(folded: boolean) {
  const [oneRow, setOneRow] = useState(false);
  const gridRef = useRef<HTMLElement | null>(null);
  const foldedRef = useRef(folded);

  const measure = useCallback(() => {
    const grid = gridRef.current;
    if (!grid || !foldedRef.current) return;
    const widths = measureRow(grid);
    if (widths) setOneRow(fitsOneRow(widths));
  }, []);

  useLayoutEffect(() => {
    foldedRef.current = folded;
    measure();
  });

  const ref = useCallback(
    (grid: HTMLElement | null) => {
      gridRef.current = grid;
      if (!grid || typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(measure);
      observer.observe(grid);
      return () => {
        observer.disconnect();
        gridRef.current = null;
      };
    },
    [measure],
  );

  return { oneRow: folded && oneRow, gridRef: ref };
}
