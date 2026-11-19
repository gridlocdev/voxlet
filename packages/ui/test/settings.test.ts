import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, keyFocus, memorySettings, parseSettings, stepSpeed } from '../src/index.ts';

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
});
