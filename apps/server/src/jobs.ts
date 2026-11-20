/**
 * Transcription jobs on the NAS server (PRD §15): one runs at a time, the rest wait their turn. The page starts one
 * with `POST /api/memos/<id>/transcribe`, follows it with `GET /api/jobs/<job>` and cancels it with `DELETE`.
 */
import { randomUUID } from 'node:crypto';

export type JobState = 'waiting' | 'running' | 'done' | 'failed' | 'cancelled';

export interface JobStatus {
  readonly id: string;
  /** The memo's id. */
  readonly memo: string;
  readonly state: JobState;
  /** 0 to 100 while running. */
  readonly progress: number;
  readonly error: string | null;
}

/** Runs one memo's transcription to the end, reporting progress; stops when the signal aborts. */
export type JobWork = (
  memo: string,
  onProgress: (percent: number) => void,
  signal: AbortSignal,
) => Promise<void>;

/** Finished jobs kept for the page to read. */
const KEEP = 100;

interface Job {
  status: JobStatus;
  readonly stop: AbortController;
}

export class Jobs {
  readonly #work: JobWork;
  readonly #jobs = new Map<string, Job>();
  #running = false;

  constructor(work: JobWork) {
    this.#work = work;
  }

  /** Queues a memo; one already waiting or running for it is returned instead of a second. */
  add(memo: string): JobStatus {
    for (const job of this.#jobs.values())
      if (job.status.memo === memo && (job.status.state === 'waiting' || job.status.state === 'running'))
        return job.status;
    const status: JobStatus = { id: randomUUID(), memo, state: 'waiting', progress: 0, error: null };
    this.#jobs.set(status.id, { status, stop: new AbortController() });
    this.#forget();
    void this.#next();
    return status;
  }

  get(id: string): JobStatus | null {
    return this.#jobs.get(id)?.status ?? null;
  }

  /** Cancel Transcription: a waiting job is dropped, a running one stopped. */
  cancel(id: string): JobStatus | null {
    const job = this.#jobs.get(id);
    if (!job) return null;
    if (job.status.state === 'waiting') job.status = { ...job.status, state: 'cancelled' };
    else if (job.status.state === 'running') job.stop.abort();
    return job.status;
  }

  /** Resolves when nothing is waiting or running: for tests and shutting down. */
  async idle(): Promise<void> {
    while (this.#running || [...this.#jobs.values()].some((j) => j.status.state === 'waiting'))
      await new Promise((r) => setTimeout(r, 10));
  }

  async #next(): Promise<void> {
    if (this.#running) return;
    const job = [...this.#jobs.values()].find((j) => j.status.state === 'waiting');
    if (!job) return;
    this.#running = true;
    job.status = { ...job.status, state: 'running' };
    try {
      await this.#work(
        job.status.memo,
        (progress) => {
          job.status = { ...job.status, progress };
        },
        job.stop.signal,
      );
      job.status = { ...job.status, state: 'done', progress: 100 };
    } catch (e) {
      job.status = job.stop.signal.aborted
        ? { ...job.status, state: 'cancelled' }
        : { ...job.status, state: 'failed', error: e instanceof Error ? e.message : String(e) };
    } finally {
      this.#running = false;
    }
    void this.#next();
  }

  #forget(): void {
    const finished = [...this.#jobs.values()].filter(
      (j) => j.status.state !== 'waiting' && j.status.state !== 'running',
    );
    for (const job of finished.slice(0, Math.max(0, finished.length - KEEP)))
      this.#jobs.delete(job.status.id);
  }
}
