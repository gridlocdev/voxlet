import {
  CHUNK_MS,
  MAX_RECORDING_MS,
  Recorder,
  RecordingError,
  STOPPED_WAIT_MS,
  STOP_WAIT_MS,
  WEBKIT_BITS_PER_SECOND,
  isWebKit,
} from '@voxlet/ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeMediaRecorder, fakeMic, stubFrames } from './helpers.ts';

const MIC = { deviceId: null, echoCancellation: true, noiseSuppression: true, autoGain: true };

beforeEach(() => stubFrames());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Recorder (PRD §5)', () => {
  it('turns the microphone off and goes back to idle when starting fails after the mic opened', async () => {
    const mic = fakeMic();
    const recorder = new Recorder({
      ...mic.host,
      makeRecorder: () => {
        throw new Error('NotSupportedError');
      },
    });
    await expect(recorder.start(MIC)).rejects.toBeInstanceOf(RecordingError);
    expect(recorder.state.value).toBe('idle');
    expect(mic.track.stopped).toBe(true);
  });

  it('keeps what was recorded when the MediaRecorder stopped by itself before stop()', async () => {
    const mic = fakeMic();
    let made: FakeMediaRecorder | null = null;
    const recorder = new Recorder({
      ...mic.host,
      makeRecorder: () =>
        (made = new FakeMediaRecorder(() => new Uint8Array([9, 9, 9]))) as unknown as MediaRecorder,
    });
    await recorder.start(MIC);
    mic.advance(2000);
    made!.stop(); // the microphone went away: it hands over its data and stops on its own
    const recording = await recorder.stop();
    expect(recording?.bytes).toEqual(new Uint8Array([9, 9, 9]));
  });

  it('gives up waiting for a stop that never comes, keeping what arrived', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const mic = fakeMic();
    class Silent extends FakeMediaRecorder {
      override stop(): void {
        this.state = 'inactive';
        this.dispatchEvent(
          Object.assign(new Event('dataavailable'), { data: new Blob([new Uint8Array([7])]) }),
        );
      }
    }
    const recorder = new Recorder({
      ...mic.host,
      makeRecorder: () => new Silent(() => new Uint8Array()) as never,
    });
    await recorder.start(MIC);
    mic.advance(2000);
    const stopping = recorder.stop();
    await vi.advanceTimersByTimeAsync(STOP_WAIT_MS);
    expect((await stopping)?.bytes).toEqual(new Uint8Array([7]));
    expect(recorder.state.value).toBe('idle');
  });

  it('asks for a chunk every second, one at a time, and stops only once the last one is here', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const mic = fakeMic(() => new Uint8Array([3]));
    const recorder = new Recorder(mic.host);
    await recorder.start(MIC);
    const made = mic.recorder!;
    await vi.advanceTimersByTimeAsync(CHUNK_MS);
    expect(made.requests).toBe(1);
    await vi.advanceTimersByTimeAsync(CHUNK_MS);
    expect(made.requests, 'the first is still on its way').toBe(1);
    made.chunk(new Uint8Array([1]));
    await vi.advanceTimersByTimeAsync(CHUNK_MS);
    expect(made.requests).toBe(2);
    mic.advance(3000);
    // WebKit drops the end of a recording that is stopped while a chunk is on its way.
    const stopping = recorder.stop();
    await vi.advanceTimersByTimeAsync(100);
    expect(made.state).toBe('recording');
    made.chunk(new Uint8Array([2]));
    expect((await stopping)?.bytes).toEqual(new Uint8Array([1, 2, 3]));
    await vi.advanceTimersByTimeAsync(2 * CHUNK_MS);
    expect(made.requests).toBe(2);
  });

  it('soon gives up on a MediaRecorder that had stopped without saying so', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const mic = fakeMic();
    const recorder = new Recorder(mic.host);
    await recorder.start(MIC);
    mic.recorder!.chunk(new Uint8Array([7]));
    mic.advance(2000);
    mic.recorder!.state = 'inactive'; // WebKit, when its microphone goes away
    const stopping = recorder.stop();
    await vi.advanceTimersByTimeAsync(STOPPED_WAIT_MS);
    expect((await stopping)?.bytes).toEqual(new Uint8Array([7]));
  });

  it('asks WebKit for more bits, as its Opus frames are short', async () => {
    const mic = fakeMic();
    await new Recorder({ ...mic.host, webkit: true }).start(MIC);
    expect(mic.recorderOptions?.audioBitsPerSecond).toBe(WEBKIT_BITS_PER_SECOND);
    const safari = 'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 (KHTML, like Gecko)';
    expect(isWebKit(safari)).toBe(true);
    expect(isWebKit(`${safari} Version/26.0 Safari/605.1.15`)).toBe(true);
    expect(
      isWebKit('Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'),
    ).toBe(false);
    expect(isWebKit('Mozilla/5.0 Gecko/20100101 Firefox/140.0')).toBe(false);
  });

  it('stops at the 4-hour limit on a timer, with no animation frames', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const mic = fakeMic();
    const recorder = new Recorder(mic.host);
    const reasons: string[] = [];
    recorder.onForcedStop = (reason) => reasons.push(reason);
    await recorder.start(MIC);
    await vi.advanceTimersByTimeAsync(MAX_RECORDING_MS - 1);
    expect(reasons).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(reasons).toEqual(['Stopped at the 4-hour limit.']);
  });
});
