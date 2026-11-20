/**
 * Transcription for the desktop app (PRD §15): whisper.cpp runs here in the main process, never in the page. The
 * page names a memo's audio by its path in the open folder and gets the text back to write itself, so every write
 * still goes through its store and version checks.
 */
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { TRANSCRIBE_NEEDS } from '@voxlet/core';
import {
  findWhisper,
  transcribeAudio,
  type WhisperSettings,
  type WhisperTranscript,
} from '@voxlet/node-files';

export interface TranscribeRequest {
  /** The page's name for the job, for progress and Cancel. */
  readonly job: string;
  /** The audio's path in the open memo folder. */
  readonly audio: string;
  readonly settings: WhisperSettings;
}

const str = (v: unknown) => (typeof v === 'string' ? v : undefined);

/** The tool paths from Settings; anything else is dropped. */
export function whisperSettings(raw: unknown): WhisperSettings {
  const o = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const pick = (v: unknown) => {
    const s = str(v)?.trim();
    return s && path.isAbsolute(s) ? s : undefined;
  };
  return { whisperCli: pick(o.whisperCli), ffmpeg: pick(o.ffmpeg), model: pick(o.model) };
}

export function transcribeRequest(raw: unknown): TranscribeRequest | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const o = raw as Record<string, unknown>;
  const job = str(o.job);
  const audio = str(o.audio);
  if (!job || !audio) return null;
  return { job, audio, settings: whisperSettings(o.settings) };
}

/** Null when whisper-cli, ffmpeg and a model are all there; else what Transcribe says. */
export async function transcribeProblem(settings: WhisperSettings): Promise<string | null> {
  return (await findWhisper(settings)).ok ? null : TRANSCRIBE_NEEDS;
}

export class Transcriptions {
  readonly #running = new Map<string, AbortController>();

  /**
   * Transcribes the audio at `audio` (resolved and confined by `resolve`), sending progress as it goes. Rejects
   * when it fails or is cancelled.
   */
  async run(
    raw: unknown,
    resolve: (rel: string) => string,
    progress: (job: string, percent: number) => void,
  ): Promise<WhisperTranscript> {
    const req = transcribeRequest(raw);
    if (!req) throw new Error('Not a transcription request.');
    const found = await findWhisper(req.settings);
    if (!found.ok) throw new Error(TRANSCRIBE_NEEDS);
    const file = resolve(req.audio);
    const root = await realpath(resolve(''));
    const real = await realpath(file);
    if (real !== root && !real.startsWith(root + path.sep))
      throw new Error(`“${req.audio}” isn’t in the memo folder.`);
    const stop = new AbortController();
    this.#running.set(req.job, stop);
    try {
      return await transcribeAudio(real, found.tools, {
        signal: stop.signal,
        onProgress: (p) => progress(req.job, p),
      });
    } finally {
      this.#running.delete(req.job);
    }
  }

  cancel(job: unknown): void {
    if (typeof job === 'string') this.#running.get(job)?.abort();
  }

  /** Stops every job: the app is quitting. */
  stopAll(): void {
    for (const stop of this.#running.values()) stop.abort();
  }
}
