/**
 * "Press a shortcut" in the Keyboard Shortcuts window (PRD §17): the keys pressed there are looked up in the
 * catalog instead of running anything, and the window says which command they would run.
 */
import { debounce } from '../schedule.ts';
import type { Command, CommandCatalog } from './command.ts';
import {
  SEQUENCE_MS,
  eventShortcut,
  formatShortcut,
  isComposingKey,
  isMac,
  isModifierKey,
  matchRank,
  type Shortcut,
  type ShortcutEvent,
} from './shortcut.ts';

/** What a key press would do: run these commands, wait for the second key of a two-key shortcut, or nothing. */
export type KeyLookup =
  | { readonly kind: 'commands'; readonly keys: readonly string[]; readonly commands: readonly Command[] }
  | { readonly kind: 'wait'; readonly keys: readonly string[] }
  | { readonly kind: 'none'; readonly keys: readonly string[] };

/**
 * Looks key presses up in the catalog, one after another, as the keyboard would run them from the memo list.
 * Disabled commands count, so the window names a key's command even while it is off. Two commands can share a
 * key (Delete in the Trash); both are named.
 */
export class KeyFinder {
  readonly #catalog: CommandCatalog;
  readonly #mac: boolean;
  #pending: { readonly first: Shortcut; readonly at: number } | null = null;

  constructor(catalog: CommandCatalog, mac = isMac) {
    this.#catalog = catalog;
    this.#mac = mac;
  }

  /** What `e` would do, or null for a key that is no shortcut on its own (⌘ alone, an IME key). */
  find(e: ShortcutEvent, now: number = Date.now()): KeyLookup | null {
    if (isComposingKey(e) || isModifierKey(e)) return null;
    const mac = this.#mac;
    const label = formatShortcut(eventShortcut(e, mac), mac);
    const pending = this.#pending;
    this.#pending = null;
    if (pending && now - pending.at <= SEQUENCE_MS) {
      const second = this.#catalog.all.filter((c) =>
        c.sequences.some((seq) => {
          const [a, b] = seq;
          return seq.length === 2 && !!a && !!b && same(a, pending.first) && matchRank(b, e, mac) > 0;
        }),
      );
      if (second.length > 0)
        return { kind: 'commands', keys: [formatShortcut(pending.first, mac), label], commands: second };
    }
    let bestRank = Infinity;
    let best: Command[] = [];
    for (const c of this.#catalog.all)
      for (const seq of c.sequences) {
        const [only] = seq;
        if (seq.length !== 1 || !only) continue;
        const rank = matchRank(only, e, mac);
        if (rank === 0 || rank > bestRank) continue;
        if (rank < bestRank) best = [];
        bestRank = rank;
        if (!best.includes(c)) best.push(c);
      }
    if (best.length > 0) return { kind: 'commands', keys: [label], commands: best };
    for (const c of this.#catalog.all)
      for (const seq of c.sequences) {
        const [a] = seq;
        if (seq.length === 2 && a && matchRank(a, e, mac) > 0) {
          this.#pending = { first: a, at: now };
          return { kind: 'wait', keys: [label] };
        }
      }
    return { kind: 'none', keys: [label] };
  }
}

function same(a: Shortcut, b: Shortcut): boolean {
  return a.key === b.key && a.mod === b.mod && a.shift === b.shift && a.alt === b.alt && a.ctrl === b.ctrl;
}

/** Why capturing stopped: Escape, the caller (a button, the window closing), the handler throwing, or no key. */
export type CaptureEnd = 'escape' | 'stopped' | 'error' | 'timeout';

/** How long capturing waits for a key before it gives the keyboard back on its own. */
export const CAPTURE_IDLE_MS = 30_000;

/**
 * Takes every key press on `target` before anything else sees it (the capture phase, so neither the command
 * keyboard nor a dialog runs it) and hands it to `handle`. Returns the function that stops capturing.
 *
 * It can never trap the keyboard: Escape is never taken (it stops capturing and goes on to the page as usual),
 * if `handle` throws, capturing stops before the error goes on, so the next key reaches the app, and after
 * CAPTURE_IDLE_MS without a key it stops by itself.
 */
export function captureKeys(
  target: EventTarget,
  handle: (e: KeyboardEvent) => void,
  onEnd: (why: CaptureEnd, e?: KeyboardEvent) => void,
): () => void {
  let capturing = true;
  const idle = debounce(CAPTURE_IDLE_MS, () => end('timeout'));
  idle.call();
  const end = (why: CaptureEnd, e?: KeyboardEvent) => {
    if (!capturing) return;
    capturing = false;
    idle.cancel();
    target.removeEventListener('keydown', listener, true);
    onEnd(why, e);
  };
  function listener(event: Event): void {
    const e = event as KeyboardEvent;
    if (e.key === 'Escape') {
      end('escape', e);
      return;
    }
    if (isComposingKey(e) || isModifierKey(e)) return;
    idle.call();
    e.preventDefault();
    e.stopPropagation();
    let handled = false;
    try {
      handle(e);
      handled = true;
    } finally {
      if (!handled) end('error', e);
    }
  }
  target.addEventListener('keydown', listener, true);
  return () => end('stopped');
}
