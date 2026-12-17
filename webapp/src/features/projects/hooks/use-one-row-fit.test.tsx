import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { render, screen } from '@/test/test-utils';

import { fitsOneRow, measureRow, ONE_ROW_GAPS, useOneRowFit } from './use-one-row-fit';

/** The hook's observer callback, to fire as a resize would. */
let notify: () => void = () => {};

/*
 * jsdom lays nothing out, so each element carries its box: `data-box` is
 * "left width", and the grid's `data-client-width` is its inner width.
 */
const measure = HTMLElement.prototype.getBoundingClientRect;

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        notify = callback;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const [left = 0, width = 0] = (this.dataset.box ?? '').split(' ').map(Number);
    return DOMRect.fromRect({ x: left, y: 0, width, height: width ? 20 : 0 });
  };
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return Number(this.dataset.clientWidth ?? 0);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  HTMLElement.prototype.getBoundingClientRect = measure;
});

/*
 * A folded header on its two-row layout: the title stretched to 800px though
 * its contents end at 300, three tabs spanning 280px, actions 120px wide.
 * Side by side they need 300 + 280 + 120 + the two gaps.
 */
const NEEDED = 300 + 280 + 120 + ONE_ROW_GAPS;

function HeaderRow() {
  return (
    <>
      <div data-head-area="title" data-box="0 800">
        <span data-box="0 24" />
        <h1 data-box="32 200">Platform Foundation</h1>
        <span hidden />
        <button type="button" data-box="240 60">
          On track
        </button>
      </div>
      <div role="tablist">
        <a role="tab" data-box="0 100" href="#list">
          List
        </a>
        <a role="tab" data-box="100 100" href="#board">
          Board
        </a>
        <a role="tab" data-box="200 80" href="#files">
          Files
        </a>
      </div>
      <div data-head-area="actions" data-box="880 120" />
    </>
  );
}

function Header({ folded, width }: { folded: boolean; width: number }) {
  const { oneRow, gridRef } = useOneRowFit(folded);

  return (
    <div
      ref={gridRef}
      data-testid="grid"
      data-client-width={width}
      data-one-row={oneRow || undefined}
    >
      <HeaderRow />
    </div>
  );
}

describe('fitsOneRow', () => {
  const widths = { title: 300, tabs: 280, actions: 120 };

  it('fits when the name, tabs, actions and gaps take no more than the width', () => {
    expect(fitsOneRow({ ...widths, available: NEEDED })).toBe(true);
    expect(fitsOneRow({ ...widths, available: NEEDED + 200 })).toBe(true);
  });

  it('does not fit a pixel short', () => {
    expect(fitsOneRow({ ...widths, available: NEEDED - 1 })).toBe(false);
  });
});

describe('measureRow', () => {
  it('measures what each piece needs, not the box it is stretched to', () => {
    render(
      <div data-testid="grid" data-client-width={1000}>
        <HeaderRow />
      </div>,
    );

    expect(measureRow(screen.getByTestId('grid'))).toEqual({
      title: 300,
      tabs: 280,
      actions: 120,
      available: 1000,
    });
  });

  it('has nothing to measure without the tabs', () => {
    render(
      <div data-testid="grid">
        <div data-head-area="title" />
        <div data-head-area="actions" />
      </div>,
    );

    expect(measureRow(screen.getByTestId('grid'))).toBeNull();
  });
});

describe('useOneRowFit', () => {
  it('puts the tabs beside the name when they all fit', () => {
    render(<Header folded width={NEEDED} />);

    expect(screen.getByTestId('grid')).toHaveAttribute('data-one-row');
  });

  it('keeps the tabs on their own row when they do not', () => {
    render(<Header folded width={NEEDED - 1} />);

    expect(screen.getByTestId('grid')).not.toHaveAttribute('data-one-row');
  });

  it('leaves the full header alone', () => {
    render(<Header folded={false} width={2000} />);

    expect(screen.getByTestId('grid')).not.toHaveAttribute('data-one-row');
  });

  it('measures again when the bar narrows, and when the header unfolds', () => {
    const { rerender } = render(<Header folded width={1000} />);
    const grid = screen.getByTestId('grid');
    expect(grid).toHaveAttribute('data-one-row');

    // The sidebar opens: the bar is narrower, and nothing else re-renders.
    grid.dataset.clientWidth = String(NEEDED - 1);
    act(() => notify());
    expect(grid).not.toHaveAttribute('data-one-row');

    grid.dataset.clientWidth = '1000';
    act(() => notify());
    expect(grid).toHaveAttribute('data-one-row');

    rerender(<Header folded={false} width={1000} />);
    expect(grid).not.toHaveAttribute('data-one-row');
  });
});
