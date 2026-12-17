import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { render, screen } from '@/test/test-utils';

import { useFitToWindow } from './use-fit-to-window';

/** What the hook's observer was asked to watch, and a way to fire it. */
let observed: Element[] = [];
let notify: () => void = () => {};

beforeEach(() => {
  observed = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        notify = callback;
      }
      observe(target: Element) {
        observed.push(target);
      }
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('innerHeight', 900);
});

const measure = HTMLElement.prototype.getBoundingClientRect;

afterEach(() => {
  vi.unstubAllGlobals();
  HTMLElement.prototype.getBoundingClientRect = measure;
});

function Pane({
  property,
  scrolls = false,
}: {
  property: 'height' | 'maxHeight';
  /** Whether the page around it scrolls, as the layout's `<main>` does. */
  scrolls?: boolean;
}) {
  const ref = useFitToWindow(property);

  return (
    <div data-testid="page" style={scrolls ? { overflowY: 'auto' } : undefined}>
      <header data-testid="header" />
      <div data-testid="region">
        <p data-testid="toolbar" />
        <div ref={ref} data-testid="pane" />
        <p data-testid="note" />
      </div>
    </div>
  );
}

/** jsdom lays nothing out, so where things sit is set by hand. */
function placeAt(element: HTMLElement, top: number, bottom = top) {
  element.getBoundingClientRect = () => ({ top, bottom }) as DOMRect;
}

describe('useFitToWindow', () => {
  it('reaches the bottom of the window, leaving a small gap', () => {
    HTMLElement.prototype.getBoundingClientRect = () => ({ top: 200 }) as DOMRect;
    render(<Pane property="height" />);

    expect(screen.getByTestId('pane').style.height).toBe('684px');
  });

  it('writes a max height when asked, so a short pane can end early', () => {
    HTMLElement.prototype.getBoundingClientRect = () => ({ top: 200 }) as DOMRect;
    render(<Pane property="maxHeight" />);

    const pane = screen.getByTestId('pane');
    expect(pane.style.maxHeight).toBe('684px');
    expect(pane.style.height).toBe('');
  });

  it('keeps a usable floor in a short window', () => {
    HTMLElement.prototype.getBoundingClientRect = () => ({ top: 800 }) as DOMRect;
    render(<Pane property="height" />);

    expect(screen.getByTestId('pane').style.height).toBe('240px');
  });

  it('fits inside a scrolling page without leaving the page anything to scroll', () => {
    render(<Pane property="height" scrolls />);
    const page = screen.getByTestId('page');
    const pane = screen.getByTestId('pane');

    // The page starts under a 64px top bar; the pane 236px into it, with 36px
    // of the page's own spacing (and a note) laid out after it.
    placeAt(page, 64);
    Object.defineProperty(page, 'clientHeight', { configurable: true, value: 836 });
    placeAt(pane, 300, 500);
    placeAt(screen.getByTestId('region'), 0, 536);
    notify();

    // 836 - 236 - 36: the pane's foot plus what follows it ends at the page's.
    expect(pane.style.height).toBe('564px');
  });

  it('watches what sits around the pane, and grows when it shrinks', () => {
    HTMLElement.prototype.getBoundingClientRect = () => ({ top: 260 }) as DOMRect;
    render(<Pane property="height" />);
    const pane = screen.getByTestId('pane');
    expect(pane.style.height).toBe('624px');

    // The header, the toolbar and the note, never the pane's own ancestors:
    // the height written here resizes those, and watching them would chase
    // its own tail.
    expect(observed).toContain(screen.getByTestId('header'));
    expect(observed).toContain(screen.getByTestId('toolbar'));
    expect(observed).toContain(screen.getByTestId('note'));
    expect(observed).not.toContain(screen.getByTestId('region'));
    expect(observed).not.toContain(screen.getByTestId('page'));

    // The header folds: the pane starts higher, and takes the room.
    placeAt(pane, 180);
    notify();
    expect(pane.style.height).toBe('704px');
  });
});
