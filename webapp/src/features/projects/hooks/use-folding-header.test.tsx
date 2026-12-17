import { describe, expect, it } from 'vitest';

import { fireEvent, render, screen } from '@/test/test-utils';

import {
  FOLD_AFTER,
  UNFOLD_AT,
  shouldFold,
  useFoldingHeader,
  type ScrollMetrics,
} from './use-folding-header';

const HEADER = 150;

/** A long view: plenty of room below wherever it has scrolled to. */
const long = (scrollTop: number): ScrollMetrics => ({
  scrollTop,
  scrollHeight: 5000,
  clientHeight: 600,
});

describe('shouldFold', () => {
  it('folds a pane of its own once it has scrolled a little', () => {
    expect(shouldFold(false, long(FOLD_AFTER), HEADER, false)).toBe(false);
    expect(shouldFold(false, long(FOLD_AFTER + 1), HEADER, false)).toBe(true);
  });

  it('waits on a page until it has scrolled past the header itself', () => {
    expect(shouldFold(false, long(HEADER), HEADER, true)).toBe(false);
    expect(shouldFold(false, long(HEADER + FOLD_AFTER + 1), HEADER, true)).toBe(true);
  });

  it('leaves a view that barely overflows alone, so folding cannot undo itself', () => {
    // 100px left below: folding would hand the view more than that and pull
    // the scroll back to the top.
    const short = { scrollTop: 60, scrollHeight: 760, clientHeight: 600 };
    expect(shouldFold(false, short, HEADER, false)).toBe(false);
  });

  it('stays folded on the way back up, and unfolds at the top', () => {
    expect(shouldFold(true, long(UNFOLD_AT + 1), HEADER, false)).toBe(true);
    expect(shouldFold(true, long(UNFOLD_AT), HEADER, false)).toBe(false);
  });
});

function Harness({ path }: { path: string }) {
  const { folded, stuck, headerRef, regionRef } = useFoldingHeader(path);

  return (
    <div data-testid="page" style={{ overflowY: 'auto' }}>
      <header
        ref={headerRef}
        data-testid="header"
        data-folded={folded ? 'true' : 'false'}
        data-stuck={stuck ? 'true' : 'false'}
      />
      <div ref={regionRef}>
        <div data-testid="pane" />
      </div>
    </div>
  );
}

/** jsdom lays nothing out, so the scroll geometry is set by hand. */
function scroll(element: HTMLElement, metrics: ScrollMetrics) {
  for (const [key, value] of Object.entries(metrics)) {
    Object.defineProperty(element, key, { configurable: true, value });
  }
  fireEvent.scroll(element);
}

function renderHarness(path = '/projects/p/list') {
  const view = render(<Harness path={path} />);
  Object.defineProperty(screen.getByTestId('header'), 'offsetHeight', {
    configurable: true,
    value: HEADER,
  });
  return view;
}

const folded = () => screen.getByTestId('header').dataset['folded'];

describe('useFoldingHeader', () => {
  it('folds as a view scrolls its own pane, and unfolds back at the top', () => {
    renderHarness();
    const pane = screen.getByTestId('pane');

    scroll(pane, long(200));
    expect(folded()).toBe('true');

    scroll(pane, long(0));
    expect(folded()).toBe('false');
  });

  it('ignores sideways scrolling', () => {
    renderHarness();
    const pane = screen.getByTestId('pane');

    scroll(pane, long(200));
    // Scrolled sideways at the same height: not a reason to unfold.
    scroll(pane, long(200));
    expect(folded()).toBe('true');

    // Nor is a row that only ever scrolls sideways — the board's lanes, the
    // timeline — though it sits at the top.
    const lane = document.createElement('div');
    pane.appendChild(lane);
    scroll(lane, long(0));
    expect(folded()).toBe('true');
  });

  it('follows the page too, and says when the view runs under the header', () => {
    renderHarness();
    const page = screen.getByTestId('page');
    const header = screen.getByTestId('header');

    scroll(page, long(60));
    expect(header.dataset['stuck']).toBe('true');
    expect(folded()).toBe('false');

    scroll(page, long(HEADER + FOLD_AFTER + 1));
    expect(folded()).toBe('true');

    scroll(page, long(0));
    expect(header.dataset['stuck']).toBe('false');
    expect(folded()).toBe('false');
  });

  it('opens a new tab under the whole header', () => {
    const { rerender } = renderHarness();

    scroll(screen.getByTestId('pane'), long(200));
    expect(folded()).toBe('true');

    rerender(<Harness path="/projects/p/board" />);
    expect(folded()).toBe('false');
  });
});
