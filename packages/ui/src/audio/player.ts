/**
 * Playing one memo (PRD §6.3): an audio element behind signals for what's loaded, whether it plays, where it is
 * and how fast. The window draws from the signals; commands call the methods.
 */
import { batch, signal } from '@preact/signals';
import { everyFrame } from '../schedule.ts';
import type { Speed } from '../settings.ts';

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
}

export function browserPlayerHost(): PlayerHost {
  return {
    audio: new Audio(),
    makeUrl: (bytes, mime) =>
      URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime })),
    revokeUrl: (url) => URL.revokeObjectURL(url),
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
    audio.src = this.#url;
    audio.playbackRate = this.#speed;
    batch(() => {
      this.current.value = key;
      this.durationMs.value = durationMs;
      this.positionMs.value = 0;
      this.error.value = null;
    });
  }

  unload(): void {
    const audio = this.#host.audio;
    audio.pause();
    if (this.#url) {
      audio.removeAttribute('src');
      audio.load();
      this.#host.revokeUrl(this.#url);
      this.#url = null;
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
