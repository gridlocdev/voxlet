/**
 * Playing one memo (PRD §6.3): an audio element behind signals for what's loaded, whether it plays, where it is
 * and how fast. The window draws from the signals; commands call the methods.
 */
import { batch, signal } from '@preact/signals';
import { silentRanges, type TimeRange } from '@voxlet/core';
import { everyFrame } from '../schedule.ts';
import type { Settings, Speed } from '../settings.ts';

/** ← and → move this far (§6.3). */
export const SKIP_MS = 15_000;

/** What the player needs from an audio element; tests pass a fake. */
export interface AudioOutput {
  src: string;
  currentTime: number;
  playbackRate: number;
  readonly paused: boolean;
  readonly duration: number;
  play(): Promise<void>;
  pause(): void;
  removeAttribute(name: 'src'): void;
  load(): void;
  addEventListener(type: 'play' | 'pause' | 'ended' | 'error' | 'durationchange', fn: () => void): void;
}

export interface PlayerHost {
  readonly audio: AudioOutput;
  makeUrl(bytes: Uint8Array, mime: string): string;
  revokeUrl(url: string): void;
  /** Decodes audio to mono samples, for Skip Silence (§6.4); without it, nothing is skipped. */
  decode?(bytes: Uint8Array): Promise<{ readonly samples: Float32Array; readonly sampleRate: number }>;
}

/** Memos whose silences are kept, so each is decoded once. */
const SILENCE_KEPT = 50;

export function browserPlayerHost(): PlayerHost {
  return {
    audio: new Audio(),
    makeUrl: (bytes, mime) =>
      URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime })),
    revokeUrl: (url) => URL.revokeObjectURL(url),
    decode: async (bytes) => {
      const context = new OfflineAudioContext(1, 1, 48_000);
      const buffer = await context.decodeAudioData(bytes.slice().buffer);
      return { samples: buffer.getChannelData(0), sampleRate: buffer.sampleRate };
    },
  };
}

export class Player {
  /** The loaded memo's key, or null. */
  readonly current = signal<string | null>(null);
  readonly playing = signal(false);
  readonly positionMs = signal(0);
  /**
   * From the memo's metadata: the element doesn't know a live WebM's length until it has read it all. A memo with
   * no metadata (0) takes the element's length once it knows it.
   */
  readonly durationMs = signal(0);
  /** Set when the audio couldn't play. */
  readonly error = signal<string | null>(null);

  readonly #host: PlayerHost;
  #url: string | null = null;
  #stopFrames: (() => void) | null = null;
  #speed: Speed = 1;
  #range: { readonly startMs: number; readonly endMs: number } | null = null;
  #bytes: Uint8Array | null = null;
  #skip = false;
  /** Silent ranges by memo key; empty while being found or when they couldn't be. */
  readonly #silence = new Map<string, readonly TimeRange[]>();

  constructor(host: PlayerHost = browserPlayerHost()) {
    this.#host = host;
    const audio = host.audio;
    audio.addEventListener('play', () => this.#playing(true));
    audio.addEventListener('pause', () => this.#playing(false));
    audio.addEventListener('ended', () => {
      this.#playing(false);
      this.positionMs.value = this.durationMs.peek();
    });
    audio.addEventListener('durationchange', () => {
      const ms = audio.duration * 1000;
      if (this.#url && this.durationMs.peek() === 0 && Number.isFinite(ms) && ms > 0)
        this.durationMs.value = ms;
    });
    audio.addEventListener('error', () => {
      if (!this.#url) return;
      batch(() => {
        this.#playing(false);
        this.error.value = 'This memo’s audio can’t be played.';
      });
    });
  }

  /** Loads a memo's audio, stopped at the start (§6.3). */
  load(key: string, bytes: Uint8Array, mime: string, durationMs: number): void {
    this.unload();
    const audio = this.#host.audio;
    this.#url = this.#host.makeUrl(bytes, mime);
    this.#bytes = bytes;
    audio.src = this.#url;
    audio.playbackRate = this.#speed;
    batch(() => {
      this.current.value = key;
      this.durationMs.value = durationMs;
      this.positionMs.value = 0;
      this.error.value = null;
    });
  }

  /** The loaded memo's key changed (it gained its metadata file, say): same audio, so playback goes on. */
  rekey(from: string, to: string): void {
    if (this.current.peek() !== from) return;
    const silence = this.#silence.get(from);
    if (silence) this.#silence.set(to, silence);
    this.current.value = to;
  }

  unload(): void {
    const audio = this.#host.audio;
    audio.pause();
    if (this.#url) {
      audio.removeAttribute('src');
      audio.load();
      this.#host.revokeUrl(this.#url);
      this.#url = null;
      this.#bytes = null;
    }
    batch(() => {
      this.#playing(false);
      this.current.value = null;
      this.positionMs.value = 0;
      this.durationMs.value = 0;
      this.error.value = null;
    });
  }

  async play(): Promise<void> {
    if (!this.#url) return;
    const audio = this.#host.audio;
    // Played to the end: start again from the top.
    const length = this.durationMs.peek();
    if (length > 0 && this.positionMs.peek() >= length - 10) audio.currentTime = 0;
    const range = this.#range;
    const at = this.positionMs.peek();
    if (range && (at < range.startMs || at >= range.endMs - 10)) this.seek(range.startMs);
    if (this.#skip) void this.#findSilence();
    try {
      await audio.play();
    } catch (e) {
      // Loading another memo or pausing interrupts a play that hadn't started: nothing went wrong.
      if (e instanceof DOMException && e.name === 'AbortError') return;
      this.error.value = `Couldn’t play the memo: ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  pause(): void {
    this.#host.audio.pause();
  }

  toggle(): Promise<void> {
    if (this.playing.peek()) {
      this.pause();
      return Promise.resolve();
    }
    return this.play();
  }

  seek(ms: number): void {
    if (!this.#url) return;
    const length = this.durationMs.peek();
    const to = Math.max(0, length > 0 ? Math.min(length, ms) : ms);
    this.#host.audio.currentTime = to / 1000;
    this.positionMs.value = to;
  }

  skip(deltaMs: number): void {
    this.seek(this.positionMs.peek() + deltaMs);
  }

  /**
   * Keeps playback between two points (the trim view, PRD §7): play starts at the start one, and playing stops and
   * goes back to it at the end one. Null plays the whole memo again.
   */
  limit(range: { readonly startMs: number; readonly endMs: number } | null): void {
    this.#range = range;
    if (range && this.playing.peek() && this.positionMs.peek() >= range.endMs) {
      this.pause();
      this.seek(range.startMs);
    }
  }

  /** Skip Silence (§6.4): jump over long quiet stretches while playing. A memo's are found when it first plays. */
  /** The playback settings: speed and Skip Silence. */
  follow(settings: Pick<Settings, 'speed' | 'skipSilence'>): void {
    this.setSpeed(settings.speed);
    this.setSkipSilence(settings.skipSilence);
  }

  setSkipSilence(on: boolean): void {
    this.#skip = on;
    if (on && this.playing.peek()) void this.#findSilence();
  }

  async #findSilence(): Promise<void> {
    const key = this.current.peek();
    const bytes = this.#bytes;
    const decode = this.#host.decode;
    if (!key || !bytes || !decode || this.#silence.has(key)) return;
    this.#silence.set(key, []);
    if (this.#silence.size > SILENCE_KEPT) this.#silence.delete(this.#silence.keys().next().value!);
    try {
      const { samples, sampleRate } = await decode(bytes);
      this.#silence.set(key, silentRanges(samples, sampleRate));
    } catch (e) {
      console.warn('Couldn’t find the silences in this memo:', e);
    }
  }

  /** The end of the silence `at` is in, while Skip Silence is on and no range limits playback. */
  #skipTo(at: number): number | null {
    const key = this.current.peek();
    if (!this.#skip || this.#range || !key) return null;
    return this.#silence.get(key)?.find((r) => at >= r.startMs && at < r.endMs)?.endMs ?? null;
  }

  setSpeed(speed: Speed): void {
    this.#speed = speed;
    this.#host.audio.playbackRate = speed;
  }

  #playing(on: boolean): void {
    if (this.playing.peek() === on) return;
    this.playing.value = on;
    this.#stopFrames?.();
    this.#stopFrames = null;
    if (on)
      this.#stopFrames = everyFrame(() => {
        const at = this.#host.audio.currentTime * 1000;
        const skip = this.#skipTo(at);
        if (skip !== null) return this.seek(skip);
        const length = this.durationMs.peek();
        this.positionMs.value = length > 0 ? Math.min(length, at) : at;
        const range = this.#range;
        if (range && at >= range.endMs) {
          this.pause();
          this.seek(range.startMs);
        }
      });
  }
}
