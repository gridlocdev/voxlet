/**
 * Transcription in the window (PRD §15): the queue, one job at a time, the row's “Transcribing… 40%”, Cancel, and
 * Delete Transcript with Undo (§13). Where whisper runs is the Transcriber's business.
 */
import { signal } from '@preact/signals';
import { MemoChanged, TranscribeCancelled, type Library, type Transcriber } from '@voxlet/ui';
import { message, type Step } from './edits.ts';
import type { Notice } from './host.ts';

/** What Transcribe says where nothing can transcribe: a browser with no NAS server. */
export const NO_TRANSCRIBER = 'Transcription needs the desktop app or the NAS server.';

export interface TranscribingHost {
  library(): Library | null;
  now(): number;
  say(text: string, options?: Omit<Notice, 'text'>): void;
  record(step: Step): void;
  /** ⌘Z, for a notice's Undo button. */
  undo(): void;
  /** Counts a write as under way, so closing waits for it. The transcription itself doesn't hold up closing. */
  track(work: Promise<void>): Promise<void>;
}

export class Transcribing {
  /** Memos waiting their turn, by key. */
  readonly waiting = signal<readonly string[]>([]);
  /** The memo being transcribed, and how far along. */
  readonly running = signal<{ readonly key: string; readonly progress: number } | null>(null);

  readonly #host: TranscribingHost;
  readonly #transcriber: Transcriber | null;
  #cancel: (() => void) | null = null;
  #loop: Promise<void> | null = null;

  constructor(host: TranscribingHost, transcriber: Transcriber | null) {
    this.#host = host;
    this.#transcriber = transcriber;
  }

  /**
   * “Transcribing…”, “Transcribing… 40%” once whisper-cli says how far it is (it reports once per 30 seconds of
   * audio, so a short memo never does), “Waiting to transcribe”, or null.
   */
  status(key: string): string | null {
    const running = this.running.value;
    if (running?.key !== key) return this.waiting.value.includes(key) ? 'Waiting to transcribe' : null;
    const percent = Math.round(running.progress);
    return percent > 0 ? `Transcribing… ${percent}%` : 'Transcribing…';
  }

  /** The percentage whisper-cli last reported for the memo being transcribed; 0 before its first report. */
  percent(key: string): number | null {
    const running = this.running.value;
    return running?.key === key ? Math.round(running.progress) : null;
  }

  busy(key: string): boolean {
    return this.running.value?.key === key || this.waiting.value.includes(key);
  }

  /** Transcribe (⇧⌘T): queues the memo, or says why it can't. `quiet` (a new recording) says nothing then. */
  async transcribe(key: string, quiet = false): Promise<void> {
    const transcriber = this.#transcriber;
    if (!transcriber) {
      if (!quiet) this.#host.say(NO_TRANSCRIBER, { tone: 'error' });
      return;
    }
    if (this.busy(key)) return;
    const problem = await transcriber.check().catch((e: unknown) => message(e));
    if (problem) {
      if (!quiet) this.#host.say(problem, { tone: 'error' });
      return;
    }
    this.waiting.value = [...this.waiting.peek(), key];
    this.#loop ??= this.#run(transcriber).finally(() => {
      this.#loop = null;
    });
  }

  /** Resolves once the queue is empty. */
  idle(): Promise<void> {
    return this.#loop ?? Promise.resolve();
  }

  /** Cancel Transcription: the memo stops waiting, or its running job stops. */
  cancel(key: string): void {
    if (this.running.peek()?.key === key) this.#cancel?.();
    else this.waiting.value = this.waiting.peek().filter((k) => k !== key);
  }

  /** Another folder opened: nothing queued carries over. The running job finishes into its own folder. */
  reset(): void {
    this.waiting.value = [];
  }

  async #run(transcriber: Transcriber): Promise<void> {
    for (let key = this.waiting.peek()[0]; key !== undefined; key = this.waiting.peek()[0]) {
      this.waiting.value = this.waiting.peek().slice(1);
      const library = this.#host.library();
      const memo = library?.find(key);
      if (!library || !memo) continue;
      this.running.value = { key, progress: 0 };
      const job = transcriber.start(memo, (progress) => {
        this.running.value = { key, progress };
      });
      this.#cancel = job.cancel;
      try {
        const copy = await job.done;
        await this.#host.track(
          (async () => {
            // Found again by key: it may have been renamed or moved while whisper ran.
            const now = library.find(key);
            if (copy && now) await library.setTranscript(now, copy);
            else await library.refresh();
          })().then(
            () => this.#host.say(`Transcribed “${library.find(key)?.title ?? memo.title}”.`),
            (e: unknown) => this.#failed(memo.title, e),
          ),
        );
      } catch (e) {
        if (e instanceof TranscribeCancelled) this.#host.say(`Stopped transcribing “${memo.title}”.`);
        else this.#failed(memo.title, e);
      } finally {
        this.running.value = null;
        this.#cancel = null;
      }
    }
  }

  #failed(title: string, e: unknown): void {
    const why = e instanceof MemoChanged ? 'it changed somewhere else; try again' : message(e);
    this.#host.say(`Couldn’t transcribe “${title}”: ${why}`, { tone: 'error' });
  }

  /** Delete Transcript (§15), with Undo. */
  deleteTranscript(key: string): Promise<void> {
    const library = this.#host.library();
    const memo = library?.find(key);
    if (!library || !memo?.meta?.transcript) return Promise.resolve();
    const work = async () => {
      const copy = await library.deleteTranscript(memo, new Date(this.#host.now()));
      if (!copy) return;
      this.#host.say(`Deleted the transcript of “${memo.title}”.`, {
        action: { label: 'Undo', run: () => this.#host.undo() },
      });
      this.#host.record({
        label: 'Delete Transcript',
        undo: async () => {
          const m = library.find(key);
          if (!m) throw new Error('the memo is gone');
          await library.setTranscript(m, copy);
        },
        redo: async () => {
          const m = library.find(key);
          if (!m) throw new Error('the memo is gone');
          await library.deleteTranscript(m, new Date(this.#host.now()));
        },
      });
    };
    return this.#host.track(
      work().catch((e: unknown) => {
        this.#host.say(`Couldn’t delete the transcript: ${message(e)}`, { tone: 'error' });
      }),
    );
  }
}
