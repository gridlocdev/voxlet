/**
 * Transcribing a memo (PRD §15), wherever it runs: the desktop app's main process, or the NAS server. The window
 * asks through this and never runs whisper itself.
 */
import { TRANSCRIBE_NEEDS, type Memo } from '@voxlet/core';
import type { TranscriptCopy } from '../library/transcripts.ts';
import { wait } from '../schedule.ts';
import type { NasStore } from './nasStore.ts';

export interface TranscribeJob {
  /**
   * The transcript, for the window to write; or null when the other side wrote it itself (the NAS server), so the
   * window reads the folder again. Rejects when it failed or was cancelled.
   */
  readonly done: Promise<TranscriptCopy | null>;
  cancel(): void;
}

export interface Transcriber {
  /** Null when transcription can run; otherwise what Transcribe says instead. */
  check(): Promise<string | null>;
  start(memo: Memo, onProgress: (percent: number) => void): TranscribeJob;
}

/** A transcription the user stopped: no message for it. */
export class TranscribeCancelled extends Error {
  constructor() {
    super('Transcription was cancelled.');
    this.name = 'TranscribeCancelled';
  }
}

/** How often the page asks the server how a job is going. */
const POLL_MS = 1000;

/** Transcription on the NAS server (§15, §19): it runs and writes there; the page follows the job. */
export class NasTranscriber implements Transcriber {
  readonly #store: NasStore;
  readonly #available: boolean;

  /** `available`: the server's `/api/info` says it can transcribe. */
  constructor(store: NasStore, available: boolean) {
    this.#store = store;
    this.#available = available;
  }

  check(): Promise<string | null> {
    return Promise.resolve(this.#available ? null : TRANSCRIBE_NEEDS);
  }

  start(memo: Memo, onProgress: (percent: number) => void): TranscribeJob {
    let cancelled = false;
    let job: string | null = null;
    const done = (async (): Promise<null> => {
      if (!memo.id) throw new Error(`“${memo.title}” can’t be transcribed.`);
      job = (await this.#store.startTranscribe(memo.id)).id;
      if (cancelled) await this.#store.cancelJob(job);
      for (;;) {
        const status = await this.#store.job(job);
        if (status.state === 'done') return null;
        if (status.state === 'cancelled') throw new TranscribeCancelled();
        if (status.state === 'failed') throw new Error(status.error ?? 'Transcription failed.');
        onProgress(status.progress);
        await wait(POLL_MS);
      }
    })();
    return {
      done,
      cancel: () => {
        cancelled = true;
        if (job !== null) void this.#store.cancelJob(job).catch((e: unknown) => console.warn(e));
      },
    };
  }
}
