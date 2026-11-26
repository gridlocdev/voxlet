/**
 * Roving focus for lists, menus and choice groups: the app's state says which item is current, that item alone
 * has `tabindex="0"`, and the keyboard follows it. Mark the group's element with `data-roving`.
 */

/** The current item of a roving group: its one Tab stop. */
export function rovingCurrent(group: Element): HTMLElement | null {
  return group.querySelector<HTMLElement>('[tabindex="0"]');
}

/** The roving group an element is in, taken when a dialog or popup opens over it. */
export function rovingGroup(el: Element | null): Element | null {
  return el?.closest('[data-roving]') ?? null;
}

/**
 * Where the keyboard goes back to when a dialog or popup closes: the current item of the group its opener was in
 * (the selection may have moved, or the opener been deleted, while it was open), or else the opener itself.
 */
export function focusBack(opener: HTMLElement | null, group: Element | null): void {
  const back = group?.isConnected ? rovingCurrent(group) : opener;
  if (back?.isConnected && back !== back.ownerDocument.body) back.focus();
}

/**
 * The current item's ref callback: when the state makes another item current, focus moves to it if the keyboard
 * was in the group already, or had been lost (on the page body, as when the focused item was deleted). Focus
 * anywhere else, such as a field or a dialog, stays where it is.
 */
export function followFocus(item: HTMLElement | null): void {
  if (!item) return;
  const active = item.ownerDocument.activeElement;
  if (active === item) return;
  const lost = !active || active === item.ownerDocument.body;
  if (lost || item.closest('[data-roving]')?.contains(active)) item.focus({ preventScroll: true });
}

/** Keys that move through a group of `count` items; null for other keys. Stops at the ends unless `wrap`. */
export function rovingStep(key: string, at: number, count: number, wrap: boolean): number | null {
  if (count <= 0) return null;
  const last = count - 1;
  const step = (d: 1 | -1) => (wrap ? (at + d + count) % count : Math.min(last, Math.max(0, at + d)));
  switch (key) {
    case 'ArrowDown':
    case 'ArrowRight':
      return at < 0 ? 0 : step(1);
    case 'ArrowUp':
    case 'ArrowLeft':
      return at < 0 ? last : step(-1);
    case 'Home':
      return 0;
    case 'End':
      return last;
    default:
      return null;
  }
}
