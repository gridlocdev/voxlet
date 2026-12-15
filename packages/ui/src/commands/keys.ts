/** The page's one keyboard listener: every key goes through the command catalog (PRD §12). */
import type { CommandCatalog, KeyFocus } from './command.ts';

/** Where keyboard focus is, for deciding which keys are commands. */
export function keyFocus(el: Element | null): KeyFocus {
  if (!el || el === el.ownerDocument?.body) return 'list';
  // The scrubber takes no typing: Space and the arrows stay the player's commands.
  if (el.matches('input[type=range]')) return 'list';
  if (el.closest('select')) return 'choice';
  if (el.closest('input, textarea, [contenteditable=""], [contenteditable="true"]')) return 'text';
  // A button keeps focus after a click, but Space should still play: only a button reached by keyboard takes it.
  if (el.closest('button, a, [role=button], [role=menuitem]')) return focusVisible(el) ? 'control' : 'list';
  return 'list';
}

function focusVisible(el: Element): boolean {
  try {
    return el.matches(':focus-visible');
  } catch {
    // An engine without :focus-visible: treat focus as the keyboard's, as before.
    return true;
  }
}

/**
 * Keys that do nothing here when no command takes them: Backspace outside a text field, and plain characters outside
 * a field or a list of choices. Left to WebKit, Backspace goes back a page, which leaves the app, and the others make
 * the system's error sound.
 */
function isIdleKey(e: KeyboardEvent, focus: KeyFocus): boolean {
  if (focus === 'text' || e.metaKey || e.ctrlKey || e.altKey) return false;
  return e.key === 'Backspace' || (focus !== 'choice' && e.key.length === 1 && e.key !== ' ');
}

/**
 * Sends key presses on `target` to the catalog. `blocked` is true while a dialog is open; then only commands
 * the catalog's gate lets through (those that toggle their own window) run. Returns a function that stops
 * listening.
 */
export function listenForKeys(target: Window, catalog: CommandCatalog, blocked: () => boolean): () => void {
  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented) return;
    const focus = keyFocus(target.document.activeElement);
    const result = catalog.forEvent(e, focus);
    if (isIdleKey(e, focus)) e.preventDefault();
    if (!result) return;
    if (result.kind === 'wait') {
      e.preventDefault();
      return;
    }
    if (blocked() && !catalog.gate?.(result.command)) return;
    e.preventDefault();
    catalog.run(result.command.id);
  };
  target.addEventListener('keydown', onKey);
  return () => target.removeEventListener('keydown', onKey);
}
