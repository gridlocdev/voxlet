/**
 * Recording from the microphone (PRD §4, §5): MediaRecorder for the audio, an analyser for the live level,
 * and the engine to give the finished WebM its duration and cues. Signals carry the state; the window shows them.
 */
import { batch, signal } from '@preact/signals';
import { PEAK_COUNT, computePeaks, finishWebm, toBase64 } from '@voxlet/core';
import { everyFrame } from '../schedule.ts';

/** What MediaRecorder is asked for, best first (§4). */
export const RECORDING_TYPES = ['audio/webm;codecs=opus', 'audio/mp4'] as const;
/** Opus at 48 kbit/s keeps speech clear at about 0.35 MB a minute. */
export const BITS_PER_SECOND = 48_000;
/** MediaRecorder hands over a chunk this often, so a crash loses at most this much (§5.4). */
export const CHUNK_MS = 1000;
/** Shorter recordings are dropped (§5.1). */
export const MIN_RECORDING_MS = 500;
/** Recording stops by itself here (§5.1). */
export const MAX_RECORDING_MS = 4 * 60 * 60 * 1000;

/** The first type this browser can record, or null when it can record none of them. */
export function pickRecordingType(supported: (type: string) => boolean): string | null {
  return RECORDING_TYPES.find((t) => supported(t)) ?? null;
}

export type RecorderState = 'idle' | 'starting' | 'recording' | 'paused' | 'finishing';

export interface MicOptions {
  /** null: the system default (§5.3). */
  readonly deviceId: string | null;
  readonly echoCancellation: boolean;
  readonly noiseSuppression: boolean;
  readonly autoGain: boolean;
}

/** A finished recording, ready to save (§3.2). */
export interface Recording {
  readonly bytes: Uint8Array;
  readonly mime: string;
  readonly startedAt: Date;
  readonly durationMs: number;
  /** Base64 of PEAK_COUNT level bytes; '' when the audio couldn't be decoded here. */
  readonly peaks: string;
}

/** Why recording couldn't start or finish, in words for the status bar (§5.2). */
export class RecordingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RecordingError';
  }
}

/** The status-bar words for a getUserMedia failure (§5.2, §5.3). */
export function micErrorMessage(e: unknown): string {
  const name = e instanceof Error || e instanceof DOMException ? e.name : '';
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Voxlet can’t use the microphone. Allow it in the browser’s site settings.';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'No microphone is connected.';
    case 'NotReadableError':
    case 'AbortError':
      return 'The microphone is in use by another app, or stopped working.';
    default:
      return `Couldn’t start recording: ${e instanceof Error ? e.message : String(e)}`;
  }
}

/** The loudest sample in a block, 0 to 1. */
function peakOf(samples: Float32Array): number {
  let peak = 0;
  for (const s of samples) peak = Math.max(peak, Math.abs(s));
  return peak;
}

/** The peaks of encoded audio, decoded by the browser; '' when it can't. */
async function peaksOf(context: BaseAudioContext, bytes: Uint8Array): Promise<string> {
  try {
    const buffer = await context.decodeAudioData(bytes.slice().buffer);
    return toBase64(computePeaks(buffer.getChannelData(0), PEAK_COUNT));
  } catch (e) {
    console.warn('Couldn’t draw the waveform:', e);
    return '';
  }
}

/** A microphone the user can pick in Settings (§5.3). */
export interface InputDevice {
  readonly id: string;
  readonly label: string;
}

/**
 * The microphones connected now. Browsers leave labels empty until the page has used the microphone once, so
 * those get numbered names.
 */
export function inputDevices(
  devices: readonly Pick<MediaDeviceInfo, 'kind' | 'deviceId' | 'label'>[],
): InputDevice[] {
  return devices
    .filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== '')
    .map((d, i) => ({ id: d.deviceId, label: d.label || `Microphone ${i + 1}` }));
}

/** The microphones this browser reports; none when it can't tell. */
export async function browserInputs(): Promise<InputDevice[]> {
  try {
    return inputDevices(await navigator.mediaDevices.enumerateDevices());
  } catch (e) {
    console.warn('Couldn’t list the microphones:', e);
    return [];
  }
}

/** The browser pieces the recorder uses; tests and other hosts can pass their own. */
export interface RecorderHost {
  getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream>;
  isTypeSupported(type: string): boolean;
  makeRecorder(stream: MediaStream, options: MediaRecorderOptions): MediaRecorder;
  makeContext(): AudioContext;
  now(): number;
}

export function browserRecorderHost(): RecorderHost {
  return {
    getUserMedia: (c) => navigator.mediaDevices.getUserMedia(c),
    isTypeSupported: (t) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t),
    makeRecorder: (stream, options) => new MediaRecorder(stream, options),
    makeContext: () => new AudioContext(),
    now: () => performance.now(),
  };
}

interface Session {
  readonly stream: MediaStream;
  readonly recorder: MediaRecorder;
  readonly context: AudioContext;
  readonly analyser: AnalyserNode;
  readonly chunks: Blob[];
  readonly startedAt: Date;
  readonly mime: string;
  /** Time recorded before the current stretch (pauses leave gaps). */
  banked: number;
  /** When the current stretch began, by host.now(); null while paused. */
  since: number | null;
  stopFrames: () => void;
}

/** One recording at a time (§5.1). */
export class Recorder {
  readonly state = signal<RecorderState>('idle');
  readonly elapsedMs = signal(0);
  /** The input's level now, 0 to 1. */
  readonly level = signal(0);
  /** Called when the 4-hour limit or a lost microphone ends a recording; the window saves it. */
  onForcedStop: ((reason: string) => void) | null = null;

  readonly #host: RecorderHost;
  #session: Session | null = null;
  /** The stop in progress: a second stop() waits for it instead of losing it. */
  #stopping: Promise<Recording | null> | null = null;

  constructor(host: RecorderHost = browserRecorderHost()) {
    this.#host = host;
  }

  /** Whether this browser can record at all. */
  get supported(): boolean {
    return pickRecordingType((t) => this.#host.isTypeSupported(t)) !== null;
  }

  async start(mic: MicOptions): Promise<void> {
    if (this.state.peek() !== 'idle') return;
    const mime = pickRecordingType((t) => this.#host.isTypeSupported(t));
    if (!mime) throw new RecordingError('This browser can’t record audio.');
    this.state.value = 'starting';
    let stream: MediaStream;
    try {
      stream = await this.#host.getUserMedia({
        audio: {
          ...(mic.deviceId ? { deviceId: { exact: mic.deviceId } } : {}),
          channelCount: 1,
          echoCancellation: mic.echoCancellation,
          noiseSuppression: mic.noiseSuppression,
          autoGainControl: mic.autoGain,
        },
      });
    } catch (e) {
      this.state.value = 'idle';
      throw new RecordingError(micErrorMessage(e));
    }
    const context = this.#host.makeContext();
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    context.createMediaStreamSource(stream).connect(analyser);
    const recorder = this.#host.makeRecorder(stream, { mimeType: mime, audioBitsPerSecond: BITS_PER_SECOND });
    const chunks: Blob[] = [];
    recorder.addEventListener('dataavailable', (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    });
    const samples = new Float32Array(analyser.fftSize);
    const session: Session = {
      stream,
      recorder,
      context,
      analyser,
      chunks,
      startedAt: new Date(),
      mime,
      banked: 0,
      since: this.#host.now(),
      stopFrames: () => undefined,
    };
    this.#session = session;
    // A microphone that goes away (unplugged, the Mac slept) ends the recording; what was captured is kept.
    for (const track of stream.getAudioTracks())
      track.addEventListener('ended', () =>
        this.#forceStop('Recording stopped: the microphone was disconnected.'),
      );
    session.stopFrames = everyFrame((now) => {
      const elapsed = session.banked + (session.since === null ? 0 : now - session.since);
      analyser.getFloatTimeDomainData(samples);
      batch(() => {
        this.elapsedMs.value = elapsed;
        this.level.value = session.since === null ? 0 : peakOf(samples);
      });
      if (elapsed >= MAX_RECORDING_MS) this.#forceStop('Stopped at the 4-hour limit.');
    });
    recorder.start(CHUNK_MS);
    batch(() => {
      this.elapsedMs.value = 0;
      this.state.value = 'recording';
    });
  }

  pause(): void {
    const s = this.#session;
    if (!s || this.state.peek() !== 'recording' || s.since === null) return;
    s.recorder.pause();
    s.banked += this.#host.now() - s.since;
    s.since = null;
    this.state.value = 'paused';
  }

  resume(): void {
    const s = this.#session;
    if (!s || this.state.peek() !== 'paused') return;
    s.recorder.resume();
    s.since = this.#host.now();
    this.state.value = 'recording';
  }

  /**
   * Stops and gives back the recording, or null when it was too short to keep (§5.1). Throws RecordingError when
   * the browser gave back no usable audio.
   */
  stop(): Promise<Recording | null> {
    if (this.#stopping) return this.#stopping;
    const s = this.#session;
    const state = this.state.peek();
    if (!s || (state !== 'recording' && state !== 'paused')) return Promise.resolve(null);
    const stopping = this.#finish(s).finally(() => {
      if (this.#stopping === stopping) this.#stopping = null;
    });
    this.#stopping = stopping;
    return stopping;
  }

  async #finish(s: Session): Promise<Recording | null> {
    this.state.value = 'finishing';
    const measured = s.banked + (s.since === null ? 0 : this.#host.now() - s.since);
    try {
      await new Promise<void>((resolve) => {
        s.recorder.addEventListener('stop', () => resolve(), { once: true });
        s.recorder.stop();
      });
      const raw = new Uint8Array(await new Blob(s.chunks, { type: s.mime }).arrayBuffer());
      if (measured < MIN_RECORDING_MS || raw.length === 0) return null;
      let bytes: Uint8Array = raw;
      let durationMs = measured;
      if (s.mime.startsWith('audio/webm')) {
        const done = finishWebm(raw);
        if (!done.ok) throw new RecordingError(`The recording couldn’t be saved: ${done.reason}`);
        bytes = done.bytes;
        durationMs = done.durationMs;
        if (durationMs < MIN_RECORDING_MS) return null;
      }
      const peaks = await peaksOf(s.context, bytes);
      return { bytes, mime: s.mime, startedAt: s.startedAt, durationMs, peaks };
    } finally {
      this.#release(s);
    }
  }

  /** Throws the recording away. */
  cancel(): void {
    const s = this.#session;
    if (!s) return;
    if (s.recorder.state !== 'inactive') s.recorder.stop();
    this.#release(s);
  }

  #forceStop(reason: string): void {
    const state = this.state.peek();
    if (state === 'recording' || state === 'paused') this.onForcedStop?.(reason);
  }

  #release(s: Session): void {
    s.stopFrames();
    for (const track of s.stream.getTracks()) track.stop();
    s.context.close().catch((e: unknown) => console.warn('Couldn’t close the audio context:', e));
    if (this.#session === s) this.#session = null;
    batch(() => {
      this.state.value = 'idle';
      this.level.value = 0;
    });
  }
}
