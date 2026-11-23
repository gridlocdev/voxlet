import { describe, expect, it, vi } from 'vitest';
import {
  CommandCatalog,
  DEFAULT_SETTINGS,
  keyFocus,
  localSettings,
  memorySettings,
  parseSettings,
  stepSpeed,
} from '../src/index.ts';

describe('settings (PRD §14)', () => {
  it('keeps good fields and defaults bad ones one by one', () => {
    const s = parseSettings({
      theme: 'dark',
      speed: 3,
      inputDevice: '',
      echoCancellation: true,
      autoGain: 'no',
    });
    expect(s).toEqual({ ...DEFAULT_SETTINGS, theme: 'dark', echoCancellation: true });
    expect(parseSettings({ speed: 1.5, inputDevice: 'mic-2' })).toMatchObject({
      speed: 1.5,
      inputDevice: 'mic-2',
    });
  });

  it('reads anything that is not an object as the defaults', () => {
    expect(parseSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings('dark')).toEqual(DEFAULT_SETTINGS);
  });

  it('records as is, apart from automatic gain (§4)', () => {
    expect(DEFAULT_SETTINGS).toMatchObject({
      echoCancellation: false,
      noiseSuppression: false,
      autoGain: true,
    });
  });

  it('steps the speed and stops at the ends (§6.3)', () => {
    expect(stepSpeed(1, 1)).toBe(1.25);
    expect(stepSpeed(1, -1)).toBe(0.75);
    expect(stepSpeed(2, 1)).toBe(2);
    expect(stepSpeed(0.5, -1)).toBe(0.5);
  });

  it('keeps settings in memory for tests', () => {
    const storage = memorySettings({ theme: 'light' });
    expect(storage.load().theme).toBe('light');
    storage.save({ ...storage.load(), speed: 2 });
    expect(storage.load().speed).toBe(2);
  });

  it('hears settings another window saved', () => {
    const items = new Map<string, string>();
    const events = new EventTarget();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => items.get(k) ?? null,
      setItem: (k: string, v: string) => void items.set(k, v),
    });
    vi.stubGlobal('addEventListener', events.addEventListener.bind(events));
    const heard: string[] = [];
    localSettings().watch!((s) => heard.push(s.theme));
    items.set('voxlet.settings', JSON.stringify({ ...DEFAULT_SETTINGS, theme: 'dark' }));
    events.dispatchEvent(Object.assign(new Event('storage'), { key: 'voxlet.settings' }));
    events.dispatchEvent(Object.assign(new Event('storage'), { key: 'something.else' }));
    expect(heard).toEqual(['dark']);
    vi.unstubAllGlobals();
  });

  it('treats nothing focused as the list', () => {
    expect(keyFocus(null)).toBe('list');
  });

  /** An element that matches the selectors listed, as `closest` and `matches` see them. */
  const element = (...selectors: string[]) =>
    ({
      ownerDocument: { body: null },
      matches: (s: string) => selectors.includes(s),
      closest: (s: string) => (selectors.some((m) => s.split(', ').includes(m)) ? {} : null),
    }) as unknown as Element;

  it('leaves Space and the arrows to the player on the scrubber and on a clicked button', () => {
    expect(keyFocus(element('input[type=range]', 'input'))).toBe('list');
    expect(keyFocus(element('button'))).toBe('list');
    expect(keyFocus(element('button', ':focus-visible'))).toBe('control');
    expect(keyFocus(element('input'))).toBe('text');
  });

  it('lets ⌘ shortcuts run from a dropdown, and leaves its plain keys to it', () => {
    expect(keyFocus(element('select'))).toBe('choice');
    const catalog = new CommandCatalog([
      {
        id: 'record',
        title: 'New Recording',
        description: 'Records.',
        group: 'File',
        shortcuts: ['mod+n'],
        run: () => undefined,
      },
      {
        id: 'next',
        title: 'Next Memo',
        description: 'Selects the next memo.',
        group: 'View',
        shortcuts: ['down'],
        run: () => undefined,
      },
    ]);
    const key = (key: string, metaKey = false) =>
      catalog.forEvent(
        { key, code: '', metaKey, ctrlKey: false, altKey: false, shiftKey: false },
        'choice',
        0,
        true,
      );
    expect(key('n', true)).toMatchObject({ kind: 'run', command: { id: 'record' } });
    expect(key('ArrowDown')).toBeNull();
  });
});
