/**
 * The crash spools (PRD §5.4): the recording in progress is written into its folder as it arrives, and a recording
 * kept after a failed save keeps its spool until a save works.
 */
import { RecordingSpool, type ChunkSource, type MemoStore, type Recording } from '@voxlet/ui';

export class Spools {
  /** The recording in progress, and its spool (none when no folder is open). */
  #current: { readonly source: ChunkSource; readonly spool: RecordingSpool | null } | null = null;
  readonly #kept = new Map<Recording, RecordingSpool>();
  readonly #store: () => MemoStore | undefined;
  readonly #onError: (e: unknown) => void;

  constructor(store: () => MemoStore | undefined, onError: (e: unknown) => void) {
    this.#store = store;
    this.#onError = onError;
  }

  /** A chunk of the recording in progress; a new source starts a new spool. */
  add(chunk: Blob, source: ChunkSource): void {
    if (this.#current?.source !== source) {
      const store = this.#store();
      this.#current = { source, spool: store ? new RecordingSpool(store, source, this.#onError) : null };
    }
    this.#current.spool?.add(chunk);
  }

  /** The finished recording's spool; the next recording starts its own. */
  take(): RecordingSpool | null {
    const spool = this.#current?.spool ?? null;
    this.#current = null;
    return spool;
  }

  keep(recording: Recording, spool: RecordingSpool): void {
    this.#kept.set(recording, spool);
  }

  /** The recording is saved: its spool goes. */
  async saved(recording: Recording): Promise<void> {
    await this.drop(this.#kept.get(recording));
    this.#kept.delete(recording);
  }

  /** The spools this window owns, which the recovery dialog leaves alone. */
  ids(): Set<string> {
    const own = new Set([...this.#kept.values()].map((s) => s.id));
    if (this.#current?.spool) own.add(this.#current.spool.id);
    return own;
  }

  async drop(spool: RecordingSpool | null | undefined): Promise<void> {
    try {
      await spool?.discard();
    } catch (e) {
      console.warn('Couldn’t remove a finished recording’s spool:', e);
    }
  }
}
