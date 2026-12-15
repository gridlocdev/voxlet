import {
  Recorder,
  SYSTEM_AUDIO_REFUSED,
  SYSTEM_BITS_PER_SECOND,
  SystemAudioError,
  browserRecorderHost,
  type RecorderHost,
} from '@voxlet/ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { desktopRecorderHost, type SoundStream, type SystemAudioAccess } from '../src/index.ts';
import { FakeTrack, fakeMic, makeApp, record, stubFrames, type TestApp } from './helpers.ts';

const MIC = { deviceId: null, echoCancellation: true, noiseSuppression: true, autoGain: true };

beforeEach(() => stubFrames());
afterEach(() => vi.unstubAllGlobals());

describe('Recorder: system audio (PRD §5.5)', () => {
  it('records the system audio alone without opening the microphone', async () => {
    const mic = fakeMic(undefined, { systemAudio: true });
    const recorder = new Recorder(mic.host);
    expect(recorder.systemAudio).toBe(true);
    await recorder.start(MIC, 'system');
    expect(mic.opened).toBe(0);
    mic.advance(2000);
    const recording = await recorder.stop();
    expect(recording).toMatchObject({ source: 'system', durationMs: 2000 });
    expect(mic.recorderOptions?.audioBitsPerSecond).toBe(SYSTEM_BITS_PER_SECOND);
    expect(mic.mixChannels).toBe(2);
    expect(mic.systemTrack.stopped).toBe(true);
  });

  it('records both, and stops both when it ends', async () => {
    const mic = fakeMic(undefined, { systemAudio: true });
    const recorder = new Recorder(mic.host);
    await recorder.start(MIC, 'both');
    expect(mic.opened).toBe(1);
    mic.advance(1500);
    expect((await recorder.stop())?.source).toBe('both');
    expect(mic.recorderOptions?.audioBitsPerSecond).toBe(SYSTEM_BITS_PER_SECOND);
    expect(mic.mixChannels).toBe(2);
    expect(mic.track.stopped).toBe(true);
    expect(mic.systemTrack.stopped).toBe(true);
  });

  it('says the system refused, and leaves no microphone open', async () => {
    const mic = fakeMic(undefined, { systemAudio: true });
    mic.refuseSystem = new DOMException('Permission denied', 'NotAllowedError');
    const recorder = new Recorder(mic.host);
    const failed = recorder.start(MIC, 'both');
    await expect(failed).rejects.toBeInstanceOf(SystemAudioError);
    await expect(failed).rejects.toMatchObject({ message: SYSTEM_AUDIO_REFUSED, refused: true });
    expect(mic.opened).toBe(0);
    expect(recorder.state.value).toBe('idle');
  });

  it('stops the system audio when the microphone can’t be had', async () => {
    const mic = fakeMic(undefined, { systemAudio: true });
    mic.refuse = new DOMException('Permission denied', 'NotAllowedError');
    const recorder = new Recorder(mic.host);
    await expect(recorder.start(MIC, 'both')).rejects.not.toBeInstanceOf(SystemAudioError);
    expect(mic.systemTrack.stopped).toBe(true);
    expect(recorder.state.value).toBe('idle');
  });

  it('stops and keeps what was recorded when the system audio ends', async () => {
    const mic = fakeMic(undefined, { systemAudio: true });
    const recorder = new Recorder(mic.host);
    const reasons: string[] = [];
    recorder.onForcedStop = (reason) => reasons.push(reason);
    await recorder.start(MIC, 'system');
    mic.systemTrack.dispatchEvent(new Event('ended'));
    expect(reasons).toEqual(['Recording stopped: system audio ended.']);
  });

  it('isn’t offered where the host can’t capture it', async () => {
    const recorder = new Recorder(fakeMic().host);
    expect(recorder.systemAudio).toBe(false);
    await expect(recorder.start(MIC, 'system')).rejects.toBeInstanceOf(SystemAudioError);
  });
});

const base = (): RecorderHost => ({
  ...browserRecorderHost(),
  makeContext: () => fakeMic().host.makeContext(),
});

describe('desktopRecorderHost (PRD §5.5)', () => {
  it('turns the app’s refusal into the refused error', async () => {
    const access: SystemAudioAccess = { allow: () => Promise.resolve('denied'), openSettings: vi.fn() };
    const host = desktopRecorderHost(access, base());
    await expect(host.getSystemAudio!()).rejects.toMatchObject({ refused: true });
  });

  it('asks for the screen’s audio and keeps only the audio', async () => {
    const audio = { kind: 'audio', stop: vi.fn() };
    const video = { kind: 'video', stop: vi.fn() };
    const tracks = [audio, video];
    const stream = {
      getVideoTracks: () => tracks.filter((t) => t.kind === 'video'),
      getAudioTracks: () => tracks.filter((t) => t.kind === 'audio'),
      removeTrack: (t: (typeof tracks)[number]) => tracks.splice(tracks.indexOf(t), 1),
    };
    const getDisplayMedia = vi.fn(() => Promise.resolve(stream));
    vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia } });
    const host = desktopRecorderHost(
      { allow: () => Promise.resolve('granted'), openSettings: vi.fn() },
      base(),
    );
    const got = await host.getSystemAudio!();
    expect(getDisplayMedia).toHaveBeenCalledWith({
      video: true,
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2 },
    });
    expect(video.stop).toHaveBeenCalled();
    expect(got.getAudioTracks()).toEqual([audio]);
    expect(got.getVideoTracks()).toEqual([]);
  });
});

/** The app's sound, handed over piece by piece, and a context that notes what is laid out on its clock. */
function streamedSound(rate = 1000) {
  const waiting: ((samples: Float32Array | null) => void)[] = [];
  const laid: { at: number; left: number[]; right: number[] }[] = [];
  const track = new FakeTrack();
  const stream: SoundStream = {
    start: () => Promise.resolve(rate),
    read: () => new Promise((resolve) => waiting.push(resolve)),
    stop: vi.fn(),
  };
  const context = {
    state: 'running',
    currentTime: 0,
    close: vi.fn(() => Promise.resolve()),
    createMediaStreamDestination: () => ({ channelCount: 1, stream: { getAudioTracks: () => [track] } }),
    createBuffer: (_channels: number, frames: number) => {
      const sides = [new Float32Array(frames), new Float32Array(frames)];
      return { getChannelData: (n: number) => sides[n]! };
    },
    createBufferSource: () => {
      const piece = {
        buffer: null as unknown as { getChannelData(n: number): Float32Array },
        connect: () => undefined,
        start: (at: number) =>
          laid.push({
            at,
            left: [...piece.buffer.getChannelData(0)],
            right: [...piece.buffer.getChannelData(1)],
          }),
      };
      return piece;
    },
  };
  const makeContext = vi.fn(() => context as unknown as AudioContext);
  const host = desktopRecorderHost(
    { allow: () => Promise.resolve('granted'), openSettings: vi.fn(), stream },
    { ...base(), makeContext },
  );
  const send = async (samples: Float32Array | null) => {
    await vi.waitFor(() => expect(waiting).toHaveLength(1));
    waiting.shift()!(samples);
    await Promise.resolve();
  };
  return { host, stream, context, makeContext, track, laid, send };
}

describe('sound captured by the app (PRD §5.5)', () => {
  it('plays it at its own rate, each piece right after the last, left and right apart', async () => {
    const s = streamedSound();
    await s.host.getSystemAudio!();
    expect(s.makeContext).toHaveBeenCalledWith({ sampleRate: 1000 });
    await s.send(new Float32Array([1, -1, 2, -2]));
    await s.send(new Float32Array([3, -3]));
    await vi.waitFor(() => expect(s.laid).toHaveLength(2));
    expect(s.laid).toEqual([
      { at: 0.25, left: [1, 2], right: [-1, -2] },
      { at: 0.252, left: [3], right: [-3] },
    ]);
  });

  it('leaves a pause as long as it was while nothing comes', async () => {
    const s = streamedSound();
    await s.host.getSystemAudio!();
    await s.send(new Float32Array([1, 1]));
    await s.send(new Float32Array(0));
    s.context.currentTime = 5;
    await s.send(new Float32Array([2, 2]));
    await vi.waitFor(() => expect(s.laid.map((p) => p.at)).toEqual([0.25, 5.25]));
  });

  it('ends its track when the sound ends, which stops the recording', async () => {
    const s = streamedSound();
    await s.host.getSystemAudio!();
    const ended = vi.fn();
    s.track.addEventListener('ended', ended);
    await s.send(null);
    await vi.waitFor(() => expect(ended).toHaveBeenCalledOnce());
    expect(s.stream.stop).toHaveBeenCalledOnce();
    expect(s.context.close).toHaveBeenCalledOnce();
  });

  it('stops the sound once when the recording stops, and says nothing of it', async () => {
    const s = streamedSound();
    await s.host.getSystemAudio!();
    const ended = vi.fn();
    s.track.addEventListener('ended', ended);
    s.track.stop();
    s.track.stop();
    await s.send(null);
    expect(s.stream.stop).toHaveBeenCalledOnce();
    expect(s.context.close).toHaveBeenCalledOnce();
    expect(ended).not.toHaveBeenCalled();
  });
});

async function systemApp(
  settings: Parameters<typeof makeApp>[0] = {},
): Promise<TestApp & { ask: () => void }> {
  const mic = fakeMic(undefined, { systemAudio: true });
  const ask = vi.fn(() => Promise.resolve(true));
  const openSettings = vi.fn();
  const t = await makeApp(settings, {
    recorder: new Recorder(mic.host),
    mic: { ask, openSettings: vi.fn() },
    systemAudioSettings: openSettings,
  });
  return { ...t, mic, ask };
}

describe('Record from (PRD §5.5)', () => {
  it('saves what a memo was recorded from, without asking for the microphone for system audio alone', async () => {
    const t = await systemApp({ recordFrom: 'system' });
    await record(t, 2000);
    expect(t.ask).not.toHaveBeenCalled();
    const meta = (await t.store.list('')).find((e) => e.path.endsWith('.json'))!;
    expect(new TextDecoder().decode((await t.store.read(meta.path)).bytes)).toContain('"source": "system"');
  });

  it('records from the microphone where system audio isn’t offered, whatever the setting', async () => {
    const t = await makeApp({ recordFrom: 'both' });
    expect(t.app.recordings.source()).toBe('mic');
    expect(t.catalog.get('record.from.system')).toBeUndefined();
  });

  it('offers a checked command for each source, off while recording', async () => {
    const t = await systemApp();
    const both = t.catalog.get('record.from.both')!;
    expect(t.catalog.get('record.from.mic')!.checked?.()).toBe(true);
    expect(t.catalog.run(both.id)).toBe(true);
    expect(t.app.settings.value.recordFrom).toBe('both');
    expect(both.checked?.()).toBe(true);
    await t.app.recordings.toggle();
    expect(t.catalog.isEnabled(both)).toBe(false);
    await t.app.recordings.toggle();
  });

  it('says once to use headphones when recording both', async () => {
    const t = await systemApp({ recordFrom: 'both' });
    await t.app.recordings.toggle();
    expect(t.app.notice.value?.text).toBe('Use headphones so the other side isn’t recorded twice.');
    expect(t.app.settings.value.headphonesTold).toBe(true);
    await t.app.recordings.toggle();
    await t.app.recordings.toggle();
    expect(t.app.notice.value?.text).not.toMatch(/headphones/);
    await t.app.recordings.toggle();
  });

  it('offers Privacy Settings when the system refuses', async () => {
    const t = await systemApp({ recordFrom: 'system' });
    t.mic.refuseSystem = new DOMException('Permission denied', 'NotAllowedError');
    await t.app.recordings.toggle();
    expect(t.app.recorder.state.value).toBe('idle');
    expect(t.app.notice.value).toMatchObject({
      text: SYSTEM_AUDIO_REFUSED,
      tone: 'error',
      action: { label: 'Open Privacy Settings' },
    });
  });
});
