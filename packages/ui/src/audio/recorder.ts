/**
 * Recording from the microphone, the system audio or both (PRD §4, §5, §5.5): MediaRecorder for the audio, an
 * analyser for the live level, and the engine to give the finished WebM its duration and cues. Signals carry the
 * state; the window shows them.
 */
import { batch, signal } from '@preact/signals';
import { PEAK_COUNT, computePeaks, finishWebm, toBase64, type RecordingSource } from '@voxlet/core';
import { after, every, everyFrame, wait } from '../schedule.ts';
import { LiveBars } from './liveBars.ts';

/** How many bars the live waveform keeps (§5.1): the last four seconds. */
export const LIVE_BARS = 40;

/** What MediaRecorder is asked for (§4). Every engine Voxlet supports records Opus in WebM. */
export const RECORDING_TYPES = ['audio/webm;codecs=opus'] as const;
/** Opus at 48 kbit/s keeps speech clear at about 0.35 MB a minute. */
export const BITS_PER_SECOND = 48_000;
/** Opus's bit rate when the system audio is recorded (§5.5): stereo music and film sound, not just a voice. */
export const SYSTEM_BITS_PER_SECOND = 128_000;
/**
 * What WebKit (Safari, and the desktop app on a Mac) is asked for instead. Its encoder packs Opus in frames of 2.5 ms
 * where Chrome's are 60 ms, which takes more bits for the same sound: at 48 and 128 kbit/s it is clearly worse.
 */
export const WEBKIT_BITS_PER_SECOND = 64_000;
export const WEBKIT_SYSTEM_BITS_PER_SECOND = 160_000;
/** MediaRecorder hands over a chunk this often, so a crash loses at most this much (§5.4). */
export const CHUNK_MS = 1000;
/** Shorter recordings are dropped (§5.1). */
export const MIN_RECORDING_MS = 500;
/** Recording stops by itself here (§5.1). */
export const MAX_RECORDING_MS = 4 * 60 * 60 * 1000;
/** A MediaRecorder that hasn't said it stopped by now has stopped as far as it ever will; what it gave is kept. */
export const STOP_WAIT_MS = 5000;
/** The same, when it had stopped before it was asked to: its last events are on their way, or (WebKit) never come. */
export const STOPPED_WAIT_MS = 500;
/** Longer recordings get no waveform here: decoding them whole would take gigabytes. */
export const MAX_DECODE_MS = 30 * 60 * 1000;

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
  /** What it was recorded from (§5.5); absent when that isn't known (a recovered or imported recording). */
  readonly source?: RecordingSource;
}

/** The recording a chunk belongs to; the same object for every chunk of one recording. */
export interface ChunkSource {
  readonly startedAt: Date;
  readonly mime: string;
}

/** Why recording couldn't start or finish, in words for the status bar (§5.2). */
export class RecordingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RecordingError';
  }
}

/** System audio couldn't be recorded (§5.5). `refused`: the system said no, so Privacy Settings can help. */
export class SystemAudioError extends RecordingError {
  readonly refused: boolean;
  constructor(message: string, refused: boolean) {
    super(message);
    this.name = 'SystemAudioError';
    this.refused = refused;
  }
}

/** Shown when the system refuses system audio (§5.5). */
export const SYSTEM_AUDIO_REFUSED = 'Voxlet can’t record system audio.';

/** The SystemAudioError for a failure to get the system audio. */
export function systemAudioError(e: unknown): SystemAudioError {
  if (e instanceof SystemAudioError) return e;
  const name = e instanceof Error || e instanceof DOMException ? e.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'NotFoundError')
    return new SystemAudioError(SYSTEM_AUDIO_REFUSED, true);
  return new SystemAudioError(
    `Couldn’t record system audio: ${e instanceof Error ? e.message : String(e)}`,
    false,
  );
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

/** getUserMedia's way of saying the asked-for device isn't there. */
function isMissingDevice(e: unknown): boolean {
  const name = e instanceof Error || e instanceof DOMException ? e.name : '';
  return name === 'NotFoundError' || name === 'OverconstrainedError';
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
  /**
   * What the computer plays, as a stream with one audio track (§5.5). Only the desktop app has it, where the
   * system can capture it; it rejects when the system refuses.
   */
  getSystemAudio?(): Promise<MediaStream>;
  isTypeSupported(type: string): boolean;
  makeRecorder(stream: MediaStream, options: MediaRecorderOptions): MediaRecorder;
  /** Whether MediaRecorder is WebKit's, which needs more bits for the same sound. */
  readonly webkit?: boolean;
  makeContext(options?: AudioContextOptions): AudioContext;
  now(): number;
}

/** Whether a user agent is WebKit's own: Chrome and Edge name it too, for old pages' sake. */
export function isWebKit(userAgent: string): boolean {
  return /AppleWebKit\//.test(userAgent) && !/Chrom(e|ium)\//.test(userAgent);
}

export function browserRecorderHost(): RecorderHost {
  return {
    getUserMedia: (c) => navigator.mediaDevices.getUserMedia(c),
    isTypeSupported: (t) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t),
    makeRecorder: (stream, options) => new MediaRecorder(stream, options),
    webkit: isWebKit(navigator.userAgent),
    makeContext: (options) => new AudioContext(options),
    now: () => performance.now(),
  };
}

interface Session {
  /** What MediaRecorder records: the microphone's stream, or the mix (§5.5). */
  readonly stream: MediaStream;
  /** The streams opened for this recording, stopped when it ends. */
  readonly inputs: readonly MediaStream[];
  readonly recorder: MediaRecorder;
  readonly context: AudioContext;
  readonly analyser: AnalyserNode;
  readonly chunks: Blob[];
  /** The chunk asked for and not yet here, or null. */
  asked: Promise<void> | null;
  readonly startedAt: Date;
  readonly mime: string;
  readonly source: RecordingSource;
  /** Time recorded before the current stretch (pauses leave gaps). */
  banked: number;
  /** When the current stretch began, by host.now(); null while paused. */
  since: number | null;
  /** Resolves when the MediaRecorder has stopped: by stop(), by an error, or by itself when the mic went away. */
  readonly stopped: Promise<void>;
  stopFrames: () => void;
  /** Stops asking for chunks. */
  stopAsking: () => void;
  /** Cancels the 4-hour limit's timer. */
  stopLimit: () => void;
}

/** One recording at a time (§5.1). */
export class Recorder {
  readonly state = signal<RecorderState>('idle');
  readonly elapsedMs = signal(0);
  /** The input's level now, 0 to 1. */
  readonly level = signal(0);
  /** The live waveform: the last LIVE_BARS tenths of a second, 0 to 1 each. */
  readonly bars = signal<readonly number[]>([]);
  /** Called when the 4-hour limit, a lost microphone or ended system audio ends a recording; the window saves it. */
  onForcedStop: ((reason: string) => void) | null = null;
  /** Hears each chunk as MediaRecorder hands it over, so the window can keep it safe (§5.4). */
  onChunk: ((chunk: Blob, recording: ChunkSource) => void) | null = null;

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

  /** Whether this host can record the system audio (§5.5). */
  get systemAudio(): boolean {
    return this.#host.getSystemAudio !== undefined;
  }

  /**
   * Starts recording from `source` (§5.5). The chosen microphone, when it isn't connected, gives way to the
   * system default (§5.3): `usedDefault` says so. Throws SystemAudioError when the system audio can't be had.
   */
  async start(mic: MicOptions, source: RecordingSource = 'mic'): Promise<{ readonly usedDefault: boolean }> {
    if (this.state.peek() !== 'idle') return { usedDefault: false };
    const mime = pickRecordingType((t) => this.#host.isTypeSupported(t));
    if (!mime) throw new RecordingError('This browser can’t record audio.');
    const getSystemAudio = this.#host.getSystemAudio?.bind(this.#host);
    if (source !== 'mic' && !getSystemAudio)
      throw new SystemAudioError('System audio can’t be recorded here.', false);
    this.state.value = 'starting';
    // The system audio first: it may ask for permission, and a refusal then leaves no microphone open.
    let system: MediaStream | null = null;
    if (source !== 'mic') {
      try {
        system = await getSystemAudio!();
        if (system.getAudioTracks().length === 0) throw new DOMException('No audio track.', 'NotFoundError');
      } catch (e) {
        if (system) for (const track of system.getTracks()) track.stop();
        this.state.value = 'idle';
        throw systemAudioError(e);
      }
    }
    const open = (deviceId: string | null) =>
      this.#host.getUserMedia({
        audio: {
          ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
          channelCount: 1,
          echoCancellation: mic.echoCancellation,
          noiseSuppression: mic.noiseSuppression,
          autoGainControl: mic.autoGain,
        },
      });
    let micStream: MediaStream | null = null;
    let usedDefault = false;
    if (source !== 'system') {
      try {
        try {
          micStream = await open(mic.deviceId);
        } catch (e) {
          if (!mic.deviceId || !isMissingDevice(e)) throw e;
          micStream = await open(null);
          usedDefault = true;
        }
      } catch (e) {
        if (system) for (const track of system.getTracks()) track.stop();
        this.state.value = 'idle';
        throw new RecordingError(micErrorMessage(e));
      }
    }
    const inputs = [micStream, system].filter((s): s is MediaStream => s !== null);
    let context: AudioContext | null = null;
    let session: Session;
    try {
      context = this.#host.makeContext();
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      let stream: MediaStream;
      if (source === 'mic') {
        stream = micStream!;
        context.createMediaStreamSource(stream).connect(analyser);
      } else {
        // One stereo track of everything (§5.5): summed to mono, music and film sound lose what is panned or
        // out of phase. The microphone (mono) goes to both sides. Its processing was asked of getUserMedia, so it
        // applies to the microphone alone; the system audio goes in as it is.
        const mix = context.createGain();
        for (const input of inputs) context.createMediaStreamSource(input).connect(mix);
        const out = context.createMediaStreamDestination();
        out.channelCount = 2;
        out.channelCountMode = 'explicit';
        out.channelInterpretation = 'speakers';
        mix.connect(out);
        mix.connect(analyser);
        stream = out.stream;
        // A context made without a click may start suspended, and would then give MediaRecorder silence.
        if (context.state === 'suspended') await context.resume();
      }
      // The live level needs it running too, but the recording doesn't wait for that.
      if (context.state === 'suspended')
        context.resume().catch((e: unknown) => console.warn('No live level for this recording:', e));
      const recorder = this.#host.makeRecorder(stream, {
        mimeType: mime,
        audioBitsPerSecond: this.#bitRate(source),
      });
      const chunks: Blob[] = [];
      const chunkSource: ChunkSource = { startedAt: new Date(), mime };
      recorder.addEventListener('dataavailable', (e) => {
        if (e.data.size === 0) return;
        chunks.push(e.data);
        try {
          this.onChunk?.(e.data, chunkSource);
        } catch (err) {
          console.warn('Couldn’t keep a chunk of the recording safe:', err);
        }
      });
      const stopped = new Promise<void>((resolve) => {
        recorder.addEventListener('stop', () => resolve(), { once: true });
        recorder.addEventListener('error', () => resolve(), { once: true });
      });
      session = {
        stream,
        inputs,
        recorder,
        context,
        analyser,
        chunks,
        asked: null,
        startedAt: chunkSource.startedAt,
        mime,
        source,
        banked: 0,
        since: this.#host.now(),
        stopped,
        stopFrames: () => undefined,
        stopAsking: () => undefined,
        stopLimit: () => undefined,
      };
      // Asked for with requestData, not start(CHUNK_MS): WebKit loses the last second of a recording that is stopped
      // while it hands over a timed chunk. `#askForChunk` and `#finish` never let the two meet.
      recorder.start();
      session.stopAsking = every(CHUNK_MS, () => this.#askForChunk(session));
    } catch (e) {
      // Nothing may keep the microphone or the system audio on after a failed start.
      for (const input of inputs) for (const track of input.getTracks()) track.stop();
      context?.close().catch((err: unknown) => console.warn('Couldn’t close the audio context:', err));
      this.state.value = 'idle';
      throw new RecordingError(`Couldn’t start recording: ${e instanceof Error ? e.message : String(e)}`);
    }
    this.#session = session;
    const { analyser } = session;
    const samples = new Float32Array(analyser.fftSize);
    // A microphone that goes away (unplugged, the Mac slept) ends the recording; what was captured is kept. So
    // does system audio that ends: permission withdrawn, or the output device gone (§5.5).
    for (const track of micStream?.getAudioTracks() ?? [])
      track.addEventListener('ended', () =>
        this.#forceStop('Recording stopped: the microphone was disconnected.'),
      );
    for (const track of system?.getAudioTracks() ?? [])
      track.addEventListener('ended', () => this.#forceStop('Recording stopped: system audio ended.'));
    const live = new LiveBars(LIVE_BARS);
    session.stopFrames = everyFrame((now) => {
      const elapsed = session.banked + (session.since === null ? 0 : now - session.since);
      analyser.getFloatTimeDomainData(samples);
      const level = session.since === null ? 0 : peakOf(samples);
      const bars = session.since === null ? null : live.hear(elapsed, level);
      batch(() => {
        this.elapsedMs.value = elapsed;
        this.level.value = level;
        if (bars) this.bars.value = bars;
      });
    });
    this.#armLimit(session);
    batch(() => {
      this.elapsedMs.value = 0;
      this.state.value = 'recording';
    });
    return { usedDefault };
  }

  #bitRate(source: RecordingSource): number {
    if (this.#host.webkit) return source === 'mic' ? WEBKIT_BITS_PER_SECOND : WEBKIT_SYSTEM_BITS_PER_SECOND;
    return source === 'mic' ? BITS_PER_SECOND : SYSTEM_BITS_PER_SECOND;
  }

  /** Asks for what was recorded since the last chunk, unless that one is still on its way. */
  #askForChunk(s: Session): void {
    if (s.asked || s.recorder.state === 'inactive') return;
    s.asked = new Promise<void>((resolve) => {
      s.recorder.addEventListener('dataavailable', () => resolve(), { once: true });
    }).then(() => {
      s.asked = null;
    });
    s.recorder.requestData();
  }

  pause(): void {
    const s = this.#session;
    if (!s || this.state.peek() !== 'recording' || s.since === null) return;
    s.recorder.pause();
    s.banked += this.#host.now() - s.since;
    s.since = null;
    s.stopLimit();
    this.state.value = 'paused';
  }

  resume(): void {
    const s = this.#session;
    if (!s || this.state.peek() !== 'paused') return;
    s.recorder.resume();
    s.since = this.#host.now();
    this.#armLimit(s);
    this.state.value = 'recording';
  }

  /** The 4-hour limit on a timer, not the frame loop, which a hidden window doesn't run. */
  #armLimit(s: Session): void {
    s.stopLimit();
    s.stopLimit = after(Math.max(0, MAX_RECORDING_MS - s.banked), () =>
      this.#forceStop('Stopped at the 4-hour limit.'),
    );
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
      // It may have stopped already (the microphone went away) or never say so: don't wait for ever.
      s.stopAsking();
      if (s.asked && s.recorder.state !== 'inactive') await Promise.race([s.asked, wait(STOP_WAIT_MS)]);
      const stopping = s.recorder.state !== 'inactive';
      if (stopping) s.recorder.stop();
      await Promise.race([s.stopped, wait(stopping ? STOP_WAIT_MS : STOPPED_WAIT_MS)]);
      const raw = new Uint8Array(await new Blob(s.chunks, { type: s.mime }).arrayBuffer());
      if (measured < MIN_RECORDING_MS) return null;
      if (raw.length === 0) throw new RecordingError('The microphone gave no audio.');
      let bytes: Uint8Array = raw;
      let durationMs = measured;
      if (s.mime.startsWith('audio/webm')) {
        const done = finishWebm(raw);
        // Finishing only adds the length and seek points. When it can't, or reads less than was recorded, the
        // audio is kept as recorded: it plays, it just can't be seeked well.
        if (done.ok && done.durationMs >= measured / 2) {
          bytes = done.bytes;
          durationMs = done.durationMs;
        } else console.warn('Kept the recording unfinished:', done.ok ? 'it read short' : done.reason);
      }
      const peaks = durationMs <= MAX_DECODE_MS ? await peaksOf(s.context, bytes) : '';
      return { bytes, mime: s.mime, startedAt: s.startedAt, durationMs, peaks, source: s.source };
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
    s.stopAsking();
    s.stopLimit();
    for (const input of [s.stream, ...s.inputs]) for (const track of input.getTracks()) track.stop();
    s.context.close().catch((e: unknown) => console.warn('Couldn’t close the audio context:', e));
    if (this.#session === s) this.#session = null;
    batch(() => {
      this.state.value = 'idle';
      this.level.value = 0;
      this.bars.value = [];
    });
  }
}
