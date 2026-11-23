/**
 * Per-device settings (PRD §14): kept in this browser profile or this desktop app, never in the memo folder.
 */
import { RECORDING_SOURCES, type RecordingSource } from '@voxlet/core';

export const THEMES = ['auto', 'light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];

/** Playback speeds, slowest first (PRD §6.3). */
export const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;
export type Speed = (typeof SPEEDS)[number];

export interface Settings {
  readonly theme: Theme;
  readonly speed: Speed;
  /** The microphone's device id; null is the system default (§5.3). */
  readonly inputDevice: string | null;
  /** That microphone's name when it was chosen, for saying which one isn't connected. */
  readonly inputLabel: string | null;
  /** The browser's echo cancellation, noise suppression and automatic gain (§4). */
  readonly echoCancellation: boolean;
  readonly noiseSuppression: boolean;
  readonly autoGain: boolean;
  /** What New Recording records from (§5.5). */
  readonly recordFrom: RecordingSource;
  /** The headphones notice was shown, for the first Microphone + System Audio recording (§5.5). */
  readonly headphonesTold: boolean;
  /** Skip Silence while playing (§6.4). */
  readonly skipSilence: boolean;
  /** The sidebar of folders (§6.1). */
  readonly sidebar: boolean;
  /** The desktop app syncs with this NAS server (§12); `''` is off. */
  readonly syncServer: string;
  /** The server's token; `''` when it asks for none. */
  readonly syncToken: string;
  /** Transcribe each new recording when it is saved (§15). */
  readonly autoTranscribe: boolean;
  /** The desktop app's whisper-cli, ffmpeg and model (§15); `''` looks for them. */
  readonly whisperCli: string;
  readonly ffmpeg: string;
  readonly whisperModel: string;
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'auto',
  speed: 1,
  inputDevice: null,
  inputLabel: null,
  echoCancellation: false,
  noiseSuppression: false,
  autoGain: true,
  recordFrom: 'mic',
  headphonesTold: false,
  skipSilence: false,
  sidebar: true,
  syncServer: '',
  syncToken: '',
  autoTranscribe: false,
  whisperCli: '',
  ffmpeg: '',
  whisperModel: '',
};

/** The next speed up (`step` 1) or down (-1), stopping at the ends. */
export function stepSpeed(speed: Speed, step: 1 | -1): Speed {
  const at = SPEEDS.indexOf(speed);
  return SPEEDS[Math.min(SPEEDS.length - 1, Math.max(0, at + step))]!;
}

/**
 * Settings from stored JSON, field by field: a field that's missing or wrong takes its default, so one bad
 * value (an older version's, a hand edit) never throws the rest away.
 */
export function parseSettings(raw: unknown): Settings {
  const o = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_SETTINGS;
  const pick = <T>(value: unknown, ok: (v: unknown) => v is T, fallback: T): T =>
    ok(value) ? value : fallback;
  const oneOf =
    <T>(items: readonly T[]) =>
    (v: unknown): v is T =>
      items.includes(v as T);
  const bool = (v: unknown): v is boolean => typeof v === 'boolean';
  const text = (v: unknown): v is string => typeof v === 'string';
  return {
    theme: pick(o.theme, oneOf(THEMES), d.theme),
    speed: pick(o.speed, oneOf<Speed>(SPEEDS), d.speed),
    inputDevice: pick(
      o.inputDevice,
      (v): v is string | null => v === null || (typeof v === 'string' && v !== ''),
      d.inputDevice,
    ),
    inputLabel: pick(
      o.inputLabel,
      (v): v is string | null => v === null || typeof v === 'string',
      d.inputLabel,
    ),
    echoCancellation: pick(o.echoCancellation, bool, d.echoCancellation),
    noiseSuppression: pick(o.noiseSuppression, bool, d.noiseSuppression),
    autoGain: pick(o.autoGain, bool, d.autoGain),
    recordFrom: pick(o.recordFrom, oneOf(RECORDING_SOURCES), d.recordFrom),
    headphonesTold: pick(o.headphonesTold, bool, d.headphonesTold),
    skipSilence: pick(o.skipSilence, bool, d.skipSilence),
    sidebar: pick(o.sidebar, bool, d.sidebar),
    syncServer: pick(o.syncServer, text, d.syncServer),
    syncToken: pick(o.syncToken, text, d.syncToken),
    autoTranscribe: pick(o.autoTranscribe, bool, d.autoTranscribe),
    whisperCli: pick(o.whisperCli, text, d.whisperCli),
    ffmpeg: pick(o.ffmpeg, text, d.ffmpeg),
    whisperModel: pick(o.whisperModel, text, d.whisperModel),
  };
}

/** Where settings are kept. */
export interface SettingsStorage {
  load(): Settings;
  save(settings: Settings): void;
  /** Calls `changed` when another window saves settings. */
  watch?(changed: (settings: Settings) => void): void;
}

const KEY = 'voxlet.settings';

/**
 * Settings in `localStorage`. A browser that refuses storage (private windows, blocked site data) still
 * runs: settings then last until the window closes.
 */
export function localSettings(): SettingsStorage {
  return {
    load,
    save(settings) {
      try {
        localStorage.setItem(KEY, JSON.stringify(settings));
      } catch (e) {
        console.warn('Settings were not kept:', e);
      }
    },
    watch(changed) {
      // The browser tells every other window of this app when one of them saves.
      if (typeof addEventListener !== 'function') return;
      addEventListener('storage', (e) => {
        if (e.key === KEY || e.key === null) changed(load());
      });
    },
  };

  function load(): Settings {
    let text: string | null;
    try {
      text = localStorage.getItem(KEY);
    } catch {
      return DEFAULT_SETTINGS;
    }
    if (text === null) return DEFAULT_SETTINGS;
    try {
      return parseSettings(JSON.parse(text));
    } catch {
      return DEFAULT_SETTINGS;
    }
  }
}

/** Settings held in memory, for tests. */
export function memorySettings(
  initial: Partial<Settings> = {},
): SettingsStorage & { saved: Settings | null; savedElsewhere(patch: Partial<Settings>): void } {
  let current: Settings = { ...DEFAULT_SETTINGS, ...initial };
  const watchers: ((settings: Settings) => void)[] = [];
  return {
    saved: null,
    load: () => current,
    save(settings) {
      current = settings;
      this.saved = settings;
    },
    watch: (changed) => void watchers.push(changed),
    savedElsewhere(patch) {
      current = { ...current, ...patch };
      for (const w of watchers) w(current);
    },
  };
}
