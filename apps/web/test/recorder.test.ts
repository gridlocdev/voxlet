import { MAX_RECORDING_MS, Recorder, RecordingError, STOP_WAIT_MS } from '@voxlet/ui';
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
