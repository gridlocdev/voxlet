import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Player,
  micErrorMessage,
  pickRecordingType,
  type AudioOutput,
  type PlayerHost,
} from '../src/index.ts';

describe('recording type (PRD §4)', () => {
  it('prefers Opus in WebM and falls back to MP4', () => {
    expect(pickRecordingType(() => true)).toBe('audio/webm;codecs=opus');
    expect(pickRecordingType((t) => t === 'audio/mp4')).toBe('audio/mp4');
    expect(pickRecordingType(() => false)).toBeNull();
  });

  it('says why the microphone couldn’t start (§5.2)', () => {
    const err = (name: string) => Object.assign(new Error('x'), { name });
    expect(micErrorMessage(err('NotAllowedError'))).toMatch(/can’t use the microphone/);
    expect(micErrorMessage(err('NotFoundError'))).toBe('No microphone is connected.');
    expect(micErrorMessage(err('NotReadableError'))).toMatch(/in use/);
    expect(micErrorMessage(new Error('boom'))).toBe('Couldn’t start recording: boom');
  });
});

class FakeAudio implements AudioOutput {
  src = '';
  currentTime = 0;
  playbackRate = 1;
  paused = true;
  duration = NaN;
  readonly #listeners = new Map<string, (() => void)[]>();
  play(): Promise<void> {
    this.paused = false;
    this.emit('play');
    return Promise.resolve();
  }
  pause(): void {
    if (this.paused) return;
    this.paused = true;
    this.emit('pause');
  }
  removeAttribute(): void {
    this.src = '';
  }
  load(): void {}
  addEventListener(type: string, fn: () => void): void {
    this.#listeners.set(type, [...(this.#listeners.get(type) ?? []), fn]);
  }
  emit(type: string): void {
    for (const fn of this.#listeners.get(type) ?? []) fn();
  }
}

describe('Player (PRD §6.3)', () => {
  let frames: ((t: number) => void)[] = [];
  beforeEach(() => {
    frames = [];
    vi.stubGlobal('requestAnimationFrame', (fn: (t: number) => void) => frames.push(fn));
    vi.stubGlobal('cancelAnimationFrame', () => {
      frames = [];
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  const setup = () => {
    const audio = new FakeAudio();
    const urls: string[] = [];
    const host: PlayerHost = {
      audio,
      makeUrl: () => `blob:${urls.push('u')}`,
      revokeUrl: (u) => urls.push(`revoked ${u}`),
    };
    return { audio, urls, player: new Player(host) };
  };

  it('loads at the start, plays, follows the position and pauses', async () => {
    const { audio, player } = setup();
    player.load('m1', new Uint8Array([1]), 'audio/webm', 60_000);
    expect(player.current.value).toBe('m1');
    expect(audio.src).toBe('blob:1');
    await player.toggle();
    expect(player.playing.value).toBe(true);
    audio.currentTime = 12.5;
    frames.shift()!(0);
    expect(player.positionMs.value).toBe(12_500);
    await player.toggle();
    expect(player.playing.value).toBe(false);
  });

  it('keeps playback between the trim handles (§7)', async () => {
    const { audio, player } = setup();
    player.load('m1', new Uint8Array([1]), 'audio/webm', 60_000);
    player.limit({ startMs: 10_000, endMs: 20_000 });
    await player.play();
    expect(audio.currentTime).toBe(10);
    audio.currentTime = 20.1;
    frames.shift()!(0);
    expect(player.playing.value).toBe(false);
    expect(player.positionMs.value).toBe(10_000);
    player.limit(null);
    player.seek(30_000);
    await player.play();
    expect(player.positionMs.value).toBe(30_000);
  });

  it('skips 15 s and stays inside the memo', () => {
    const { audio, player } = setup();
    player.load('m1', new Uint8Array([1]), 'audio/webm', 20_000);
    player.skip(15_000);
    expect(audio.currentTime).toBe(15);
    player.skip(15_000);
    expect(player.positionMs.value).toBe(20_000);
    player.skip(-60_000);
    expect(player.positionMs.value).toBe(0);
  });

  it('takes the length from the audio for a memo with none, and seeks in it before then', async () => {
    const { audio, player } = setup();
    player.load('loose.m4a', new Uint8Array([1]), 'audio/mp4', 0);
    player.seek(30_000);
    expect(audio.currentTime).toBe(30);
    await player.play();
    expect(audio.currentTime).toBe(30);
    audio.duration = 90;
    audio.emit('durationchange');
    expect(player.durationMs.value).toBe(90_000);
  });

  it('says nothing when a play is interrupted by loading another memo', async () => {
    const { audio, player } = setup();
    player.load('m1', new Uint8Array([1]), 'audio/webm', 1000);
    audio.play = () => Promise.reject(new DOMException('interrupted', 'AbortError'));
    await player.play();
    expect(player.error.value).toBeNull();
    audio.play = () => Promise.reject(new DOMException('no', 'NotSupportedError'));
    await player.play();
    expect(player.error.value).toMatch(/Couldn’t play/);
  });

  it('keeps the speed across memos', () => {
    const { audio, player } = setup();
    player.setSpeed(1.5);
    player.load('m1', new Uint8Array([1]), 'audio/webm', 1000);
    expect(audio.playbackRate).toBe(1.5);
  });

  it('starts again from the top after the end, and frees the old audio on load', async () => {
    const { audio, urls, player } = setup();
    player.load('m1', new Uint8Array([1]), 'audio/webm', 1000);
    await player.play();
    audio.emit('ended');
    expect(player.playing.value).toBe(false);
    expect(player.positionMs.value).toBe(1000);
    audio.currentTime = 1;
    await player.play();
    expect(audio.currentTime).toBe(0);
    player.load('m2', new Uint8Array([2]), 'audio/webm', 1000);
    expect(urls).toContain('revoked blob:1');
  });
});
