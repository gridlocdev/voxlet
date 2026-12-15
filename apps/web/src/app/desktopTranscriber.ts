/**
 * Transcription in the desktop app (PRD §15): the app runs whisper.cpp, and the text comes back here to
 * be written through the library like any other change.
 */
import { TranscribeCancelled, type TranscribeJob, type Transcriber } from '@voxlet/ui';
import type { VoxletNative, WhisperPaths } from './native.ts';

export function desktopTranscriber(
  native: VoxletNative,
  paths: () => WhisperPaths,
  now: () => number,
): Transcriber {
  const listeners = new Map<string, (percent: number) => void>();
  native.transcribe.onProgress((job, percent) => listeners.get(job)?.(percent));
  let jobs = 0;
  return {
    check: () => native.transcribe.check(paths()),
    start(memo, onProgress): TranscribeJob {
      const job = `job-${++jobs}`;
      let cancelled = false;
      listeners.set(job, onProgress);
      const done = (async () => {
        if (!memo.audioPath) throw new Error(`“${memo.title}” has no audio file.`);
        try {
          const r = await native.transcribe.run({ job, audio: memo.audioPath, settings: paths() });
          return {
            text: r.text,
            info: {
              engine: 'whisper.cpp',
              model: r.model,
              language: r.language,
              at: new Date(now()).toISOString(),
            },
          };
        } catch (e) {
          if (cancelled) throw new TranscribeCancelled();
          throw e;
        } finally {
          listeners.delete(job);
        }
      })();
      return {
        done,
        cancel: () => {
          cancelled = true;
          native.transcribe.cancel(job);
        },
      };
    },
  };
}
