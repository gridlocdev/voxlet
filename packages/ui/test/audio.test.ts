import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LiveBars,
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

describe('live waveform (PRD §5.1)', () => {
  it('keeps the loudest level of each tenth of a second, and only the last few', () => {
    const live = new LiveBars(3);
    expect(live.hear(20, 0.1)).toBeNull();
    expect(live.hear(60, 0.5)).toBeNull();
    expect(live.hear(100, 0.2)).toEqual([0.5]);
    expect(live.hear(150, 0.3)).toBeNull();
    // A slow frame skips a tenth: the bar closes once, with what it heard.
    expect(live.hear(320, 0.9)).toEqual([0.5, 0.3]);
    let last: readonly number[] | null = null;
    for (let t = 400; t <= 2000; t += 100) last = live.hear(t, t / 10_000) ?? last;
    expect(last).toHaveLength(3);
    expect(last![2]).toBeCloseTo(0.19);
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

  it('Skip Silence jumps over the quiet stretches, found once per memo (§6.4)', async () => {
    const { audio } = setup();
    const rate = 1000;
    // 1 s of tone, 3 s of silence, 1 s of tone.
    const samples = Float32Array.from({ length: 5 * rate }, (_, i) => (i < rate || i >= 4 * rate ? 0.5 : 0));
    const decode = vi.fn(() => Promise.resolve({ samples, sampleRate: rate }));
    const skipping = new Player({ audio, makeUrl: () => 'blob:s', revokeUrl: () => undefined, decode });
    skipping.load('m1', new Uint8Array([1]), 'audio/webm', 5000);
    skipping.setSkipSilence(true);
    await skipping.play();
    await vi.waitFor(() => expect(decode).toHaveBeenCalledOnce());
    await Promise.resolve();
    audio.currentTime = 1.5;
    frames.at(-1)!(0);
    expect(skipping.positionMs.value).toBe(3800);
    skipping.pause();
    await skipping.play();
    expect(decode).toHaveBeenCalledOnce();
    skipping.setSkipSilence(false);
    audio.currentTime = 1.5;
    frames.at(-1)!(0);
    expect(skipping.positionMs.value).toBe(1500);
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
