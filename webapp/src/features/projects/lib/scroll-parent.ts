/**
 * The nearest ancestor that scrolls vertically — in the signed-in app, the
 * layout's `<main>`. Null when the window itself is what scrolls.
 */
export function scrollParent(node: HTMLElement): HTMLElement | null {
  for (let parent = node.parentElement; parent; parent = parent.parentElement) {
    const { overflowY } = getComputedStyle(parent);
    if (overflowY === 'auto' || overflowY === 'scroll') return parent;
  }
  return null;
}
