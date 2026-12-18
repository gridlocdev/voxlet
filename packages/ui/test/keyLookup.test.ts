import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CAPTURE_IDLE_MS,
  CommandCatalog,
  KeyFinder,
  SEQUENCE_MS,
  captureKeys,
  isMac,
  listenForKeys,
  type CaptureEnd,
  type CommandSpec,
  type KeyLookup,
  type ShortcutEvent,
} from '../src/index.ts';

function catalog() {
  const ran: string[] = [];
  const spec = (id: string, shortcuts: string[], more: Partial<CommandSpec> = {}): CommandSpec => ({
    id,
    title: id,
    description: id,
    group: 'Edit',
    shortcuts,
    run: () => void ran.push(id),
    ...more,
  });
  const c = new CommandCatalog([
    spec('record', ['mod+n'], { title: 'New Recording' }),
    spec('play', ['space']),
    spec('delete', ['mod+backspace']),
    spec('forever', ['mod+backspace'], { enabled: () => false }),
    spec('slower', ['[']),
    spec('inbox', ['g i']),
  ]);
  return { c, ran };
}

const key = (e: Partial<ShortcutEvent>): ShortcutEvent => ({
  key: '',
  code: '',
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  ...e,
});

const said = (r: KeyLookup | null) =>
  r && { kind: r.kind, keys: r.keys, commands: r.kind === 'commands' ? r.commands.map((c) => c.id) : [] };

/** A key press as a page gets it: preventDefault and stopPropagation, the parts the listeners use. */
class FakeKey {
  defaultPrevented = false;
  stopped = false;
  readonly type = 'keydown';
  readonly isComposing = false;
  constructor(fields: ShortcutEvent) {
    Object.assign(this, fields);
  }
  preventDefault() {
    this.defaultPrevented = true;
  }
  stopPropagation() {
    this.stopped = true;
  }
}

/**
 * A window whose key presses come from a focused element inside it: capture listeners run first, and
 * stopPropagation there keeps the key from the bubbling ones (the command keyboard). A listener that throws is
 * reported, as a browser reports it, and the rest still run.
 */
class FakeWindow {
  readonly document = { activeElement: null };
  readonly errors: unknown[] = [];
  readonly #listeners: { fn: (e: Event) => void; capture: boolean }[] = [];
  addEventListener(_type: string, fn: (e: Event) => void, capture?: boolean) {
    this.#listeners.push({ fn, capture: capture === true });
  }
  removeEventListener(_type: string, fn: (e: Event) => void, capture?: boolean) {
    const at = this.#listeners.findIndex((l) => l.fn === fn && l.capture === (capture === true));
    if (at >= 0) this.#listeners.splice(at, 1);
  }
  get listening() {
    return this.#listeners.length;
  }
  press(fields: Partial<ShortcutEvent>): FakeKey {
    const e = new FakeKey(key(fields));
    for (const phase of [true, false]) {
      for (const l of this.#listeners.filter((x) => x.capture === phase)) {
        try {
          l.fn(e as unknown as Event);
        } catch (err) {
          this.errors.push(err);
        }
      }
      if (e.stopped) break;
    }
    return e;
  }
}

describe('looking up a key in the Keyboard Shortcuts window', () => {
  it('names the command a key runs, with its key caps, and says when a key runs none', () => {
    const { c } = catalog();
    const find = new KeyFinder(c, true);
    expect(said(find.find(key({ key: 'n', code: 'KeyN', metaKey: true })))).toEqual({
      kind: 'commands',
      keys: ['⌘N'],
      commands: ['record'],
    });
    expect(said(find.find(key({ key: ' ', code: 'Space' })))).toMatchObject({
      keys: ['␣'],
      commands: ['play'],
    });
    expect(said(find.find(key({ key: 'j', code: 'KeyJ', metaKey: true })))).toEqual({
      kind: 'none',
      keys: ['⌘J'],
      commands: [],
    });
    expect(said(new KeyFinder(c, false).find(key({ key: 'n', code: 'KeyN', ctrlKey: true })))).toMatchObject({
      keys: ['Ctrl+N'],
      commands: ['record'],
    });
  });

  it('names every command that shares a key, disabled ones too', () => {
    const { c } = catalog();
    const r = new KeyFinder(c, true).find(key({ key: 'Backspace', code: 'Backspace', metaKey: true }));
    expect(said(r)).toMatchObject({ keys: ['⌘⌫'], commands: ['delete', 'forever'] });
  });

  it('waits for the second key of a two-key shortcut, for a while', () => {
    const { c } = catalog();
    const find = new KeyFinder(c, true);
    expect(said(find.find(key({ key: 'g', code: 'KeyG' }), 0))).toMatchObject({ kind: 'wait', keys: ['G'] });
    expect(said(find.find(key({ key: 'i', code: 'KeyI' }), 100))).toMatchObject({
      keys: ['G', 'I'],
      commands: ['inbox'],
    });
    find.find(key({ key: 'g', code: 'KeyG' }), 0);
    expect(said(find.find(key({ key: 'i', code: 'KeyI' }), SEQUENCE_MS + 1))).toMatchObject({ kind: 'none' });
  });

  it('ignores a modifier pressed on its own', () => {
    const { c } = catalog();
    expect(new KeyFinder(c, true).find(key({ key: 'Meta', code: 'MetaLeft', metaKey: true }))).toBeNull();
  });
});

describe('capturing keys', () => {
  function setup(handle: (e: KeyboardEvent) => void = () => undefined) {
    const { c, ran } = catalog();
    const w = new FakeWindow();
    listenForKeys(w as unknown as Window, c, () => false);
    const ends: CaptureEnd[] = [];
    const stop = captureKeys(w as unknown as EventTarget, handle, (why) => void ends.push(why));
    return { w, ran, ends, stop };
  }
  // New Recording's key on the system the tests run on: ⌘N on a Mac, Ctrl+N elsewhere.
  const modN = { key: 'n', code: 'KeyN', metaKey: isMac, ctrlKey: !isMac };

  it('takes keys before the command keyboard while on, and gives them back once stopped', () => {
    const seen: string[] = [];
    const { w, ran, ends, stop } = setup((e) => void seen.push(e.key));
    expect(w.press(modN).defaultPrevented).toBe(true);
    expect(seen).toEqual(['n']);
    expect(ran).toEqual([]);
    stop();
    stop();
    expect(ends).toEqual(['stopped']);
    w.press(modN);
    expect(ran).toEqual(['record']);
    expect(w.listening).toBe(1);
  });

  it('never takes Escape: it ends capturing and goes on to the page', () => {
    const seen: string[] = [];
    const { w, ends } = setup((e) => void seen.push(e.key));
    const esc = w.press({ key: 'Escape', code: 'Escape' });
    expect(esc.defaultPrevented).toBe(false);
    expect(esc.stopped).toBe(false);
    expect(seen).toEqual([]);
    expect(ends).toEqual(['escape']);
    expect(w.listening).toBe(1);
  });

  it('lets a modifier pressed on its own through', () => {
    const { w } = setup(() => {
      throw new Error('should not see it');
    });
    expect(w.press({ key: 'Meta', code: 'MetaLeft', metaKey: true }).defaultPrevented).toBe(false);
    expect(w.errors).toEqual([]);
  });

  it('stops when its handler throws, reports the error, and the next key reaches the app', () => {
    const { w, ran, ends } = setup(() => {
      throw new Error('lookup broke');
    });
    w.press(modN);
    expect(ran).toEqual([]);
    expect(w.errors).toEqual([new Error('lookup broke')]);
    expect(ends).toEqual(['error']);
    expect(w.listening).toBe(1);
    w.press(modN);
    expect(ran).toEqual(['record']);
  });

  describe('with no key for a while', () => {
    afterEach(() => void vi.useRealTimers());

    it('stops by itself, and each key starts the wait again', () => {
      vi.useFakeTimers();
      const { w, ran, ends } = setup();
      vi.advanceTimersByTime(CAPTURE_IDLE_MS - 1);
      w.press(modN);
      vi.advanceTimersByTime(CAPTURE_IDLE_MS - 1);
      expect(ends).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(ends).toEqual(['timeout']);
      expect(w.listening).toBe(1);
      w.press(modN);
      expect(ran).toEqual(['record']);
    });

    it('leaves no timer behind once stopped another way', () => {
      vi.useFakeTimers();
      const { ends, stop } = setup();
      stop();
      vi.advanceTimersByTime(CAPTURE_IDLE_MS * 2);
      expect(ends).toEqual(['stopped']);
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});
