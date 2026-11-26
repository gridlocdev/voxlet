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

/** Where the keyboard goes when a dialog or popup closes: its opener, and the roving group the opener was in. */
export interface Return {
  readonly opener: HTMLElement | null;
  readonly group: Element | null;
}

/** Each open dialog's return, so a dialog or popup opened from inside another one (or as it closes) takes it over. */
const returns = new WeakMap<Element, Return>();

/** The return for a dialog or popup opening now: the focused element's, or the one of the dialog the focus is in. */
export function returnFor(focused: HTMLElement | null): Return {
  const owner = focused?.closest('[aria-modal="true"]');
  return (owner && returns.get(owner)) ?? { opener: focused, group: rovingGroup(focused) };
}

/** Records the return of the modal dialog `el` is in, for whatever opens from inside it. */
export function keepReturn(el: Element | null, back: Return): void {
  const modal = el?.closest('[aria-modal="true"]');
  if (modal) returns.set(modal, back);
}

/** The return kept for the modal dialog `el` is in, which may have been handed over since it opened. */
export function keptReturn(el: Element | null, back: Return): Return {
  const modal = el?.closest('[aria-modal="true"]');
  return (modal && returns.get(modal)) ?? back;
}

/** Whether a return has nowhere to go: the focus had been lost when its dialog opened. */
function lost(back: Return): boolean {
  const usable = (el: Element | null) => el?.isConnected === true && el !== el.ownerDocument.body;
  return !usable(back.group) && !usable(back.opener);
}

/**
 * Where the keyboard goes back to when a dialog or popup closes: the current item of the group its opener was in
 * (the selection may have moved, or the opener been deleted, while it was open), or else the opener itself.
 * When `closing` is given, the keyboard only goes back if it is still in it or was lost: another dialog that
 * opened as this one closed keeps the keyboard, and goes back to this one's place when it closes.
 */
export function focusBack(opener: HTMLElement | null, group: Element | null, closing?: Element | null): void {
  if (closing) {
    const active = closing.ownerDocument.activeElement;
    if (active && active !== closing.ownerDocument.body && !closing.contains(active)) {
      // A dialog that opened after this one had already let go of the keyboard takes over where it goes back to.
      const other = active.closest('[aria-modal="true"]');
      const theirs = other && returns.get(other);
      if (other && (!theirs || lost(theirs))) returns.set(other, { opener, group });
      return;
    }
  }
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
