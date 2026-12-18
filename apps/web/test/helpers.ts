import { vi } from 'vitest';
import {
  Library,
  MemoryStore,
  Player,
  Recorder,
  memorySettings,
  type AudioOutput,
  type RecorderHost,
  type Settings,
} from '@voxlet/ui';
import { AppController, buildCommands, type ControllerOptions } from '../src/index.ts';

/** 2026-11-17 10:00 UTC, a Tuesday. */
export const NOW = Date.UTC(2026, 10, 17, 10, 0);

/** No animation frames in tests: the recorder's level meter and the player's clock stay still. */
export function stubFrames(): void {
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
}

/** An audio element that plays instantly and never decodes anything. */
export class FakeAudio implements AudioOutput {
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

export class FakeTrack extends EventTarget {
  stopped = false;
  stop(): void {
    this.stopped = true;
  }
}

/** A MediaRecorder that hands over `bytes` when stopped. */
export class FakeMediaRecorder extends EventTarget {
  state: RecordingState = 'inactive';
  readonly bytes: () => Uint8Array;
  constructor(bytes: () => Uint8Array) {
    super();
    this.bytes = bytes;
  }
  start(): void {
    this.state = 'recording';
  }
  pause(): void {
    this.state = 'paused';
  }
  resume(): void {
    this.state = 'recording';
  }
  /** How many chunks were asked for; a test hands them over with `chunk`. */
  requests = 0;
  requestData(): void {
    this.requests++;
  }
  /** Hands over a chunk, as MediaRecorder does when asked for one. */
  chunk(bytes: Uint8Array): void {
    const data = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'audio/webm;codecs=opus' });
    this.dispatchEvent(Object.assign(new Event('dataavailable'), { data }));
  }
  stop(): void {
    this.state = 'inactive';
    const data = new Blob([this.bytes() as Uint8Array<ArrayBuffer>], { type: 'audio/webm;codecs=opus' });
    this.dispatchEvent(Object.assign(new Event('dataavailable'), { data }));
    this.dispatchEvent(new Event('stop'));
  }
}

/**
 * A microphone and MediaRecorder that never touch a real device: they record WebM, take `clock` as time, and give
 * `bytes` when stopped. The bytes aren't real WebM, so the recorder keeps them as they are (the engine's WebM finishing
 * is left to its own tests).
 */
export interface FakeMic {
  readonly host: RecorderHost;
  /** Moves the recorder's clock on. */
  advance(ms: number): void;
  /** Throws this from getUserMedia, like a refused permission. */
  refuse: Error | null;
  /** Microphones that aren't connected: asking for one by id fails as getUserMedia does. */
  unplugged: string[];
  readonly track: FakeTrack;
  /** How many times the microphone was opened. */
  readonly opened: number;
  /** The system audio's track, when the host offers system audio (§5.5). */
  readonly systemTrack: FakeTrack;
  /** Rejects the next system audio request with this, as a refusal does. */
  refuseSystem: Error | null;
  /** The options the last MediaRecorder was made with. */
  readonly recorderOptions: MediaRecorderOptions | undefined;
  /** How many channels the last mix of microphone and system audio has (§5.5). */
  readonly mixChannels: number | undefined;
  /** The MediaRecorder made last. */
  readonly recorder: FakeMediaRecorder | null;
}

/** A stream of one fake track. */
function streamOf(track: FakeTrack): MediaStream {
  return { getAudioTracks: () => [track], getTracks: () => [track] } as unknown as MediaStream;
}

export function fakeMic(
  bytes: () => Uint8Array = () => new Uint8Array([1, 2, 3, 4]),
  options: { readonly systemAudio?: boolean } = {},
): FakeMic {
  let clock = 0;
  let opened = 0;
  const track = new FakeTrack();
  const systemTrack = new FakeTrack();
  let made: FakeMediaRecorder | null = null;
  let recorderOptions: MediaRecorderOptions | undefined;
  let destination: { channelCount?: number } | undefined;
  const node = { connect: () => undefined };
  const mic: FakeMic = {
    refuse: null,
    refuseSystem: null,
    unplugged: [],
    track,
    systemTrack,
    get opened() {
      return opened;
    },
    get recorder() {
      return made;
    },
    get recorderOptions() {
      return recorderOptions;
    },
    get mixChannels() {
      return destination?.channelCount;
    },
    advance: (ms) => {
      clock += ms;
    },
    host: {
      getUserMedia: (c) => {
        if (mic.refuse) return Promise.reject(mic.refuse);
        const asked = (c.audio as MediaTrackConstraints).deviceId as { exact: string } | undefined;
        if (asked && mic.unplugged.includes(asked.exact))
          return Promise.reject(new DOMException('No such device', 'OverconstrainedError'));
        opened++;
        return Promise.resolve(streamOf(track));
      },
      ...(options.systemAudio
        ? {
            getSystemAudio: () =>
              mic.refuseSystem ? Promise.reject(mic.refuseSystem) : Promise.resolve(streamOf(systemTrack)),
          }
        : {}),
      isTypeSupported: (t) => t === 'audio/webm;codecs=opus',
      makeRecorder: (_stream, options) => {
        recorderOptions = options;
        return (made = new FakeMediaRecorder(bytes)) as unknown as MediaRecorder;
      },
      makeContext: () =>
        ({
          createAnalyser: () => ({ fftSize: 1024, getFloatTimeDomainData: () => undefined }),
          state: 'running',
          createMediaStreamSource: () => node,
          createGain: () => node,
          createMediaStreamDestination: () => {
            const out = { ...node, stream: streamOf(new FakeTrack()), channelCount: 1 };
            destination = out;
            return out;
          },
          decodeAudioData: () => Promise.reject(new Error('no decoder in tests')),
          close: () => Promise.resolve(),
        }) as unknown as AudioContext,
      now: () => clock,
    },
  };
  return mic;
}

export interface TestApp {
  readonly app: AppController;
  readonly catalog: ReturnType<typeof buildCommands>;
  readonly store: MemoryStore;
  readonly mic: FakeMic;
  readonly audio: FakeAudio;
  readonly urls: string[];
}

/** A controller and catalog on a memory folder, in-memory settings, a fake microphone and a fixed clock. */
export async function makeApp(
  settings: Partial<Settings> = {},
  options: Partial<ControllerOptions> = {},
  files: Record<string, string> = {},
): Promise<TestApp> {
  stubFrames();
  const mic = fakeMic();
  const audio = new FakeAudio();
  const urls: string[] = [];
  const store = new MemoryStore('Memos', files);
  const app = new AppController({
    settings: memorySettings(settings),
    version: '0.0.0-test',
    now: () => NOW,
    locale: 'en-US',
    timeZone: 'UTC',
    recorder: new Recorder(mic.host),
    player: new Player({
      audio,
      makeUrl: () => {
        urls.push(`blob:${urls.length}`);
        return urls.at(-1)!;
      },
      revokeUrl: () => undefined,
    }),
    ...options,
  });
  const catalog = buildCommands(app);
  app.attach(new Library(store));
  await app.refresh();
  return { app, catalog, store, mic, audio, urls };
}

/** Records `ms` of (fake) audio and saves it. */
export async function record(t: TestApp, ms: number): Promise<void> {
  await t.app.recordings.toggle();
  t.mic.advance(ms);
  await t.app.recordings.toggle();
}

/** The desktop app's folder chooser, doing nothing: for the commands only the desktop app has. */
export const noFolders = { choose: () => Promise.resolve(), useDefault: () => Promise.resolve() };
