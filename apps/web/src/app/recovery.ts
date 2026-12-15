/**
 * Recordings the app stopped before saving (PRD §5.4): found in the folder when it opens, then asked about one at
 * a time in the recovery dialog.
 */
import { signal } from '@preact/signals';
import {
  LIVE_MS,
  after,
  findLeftovers,
  removeLeftover,
  trashLeftover,
  type Leftover,
  type Library,
} from '@voxlet/ui';
import type { Notice } from './host.ts';

/** What the recovery dialog needs from the window. */
export interface RecoveryHost {
  /** The folder open now. */
  library(): Library | null;
  /** The spools of this window's own recordings: in progress, or kept after a failed save. */
  ownSpools(): ReadonlySet<string>;
  now(): number;
  readonly timeZone: string | undefined;
  say(text: string, options?: Omit<Notice, 'text'>): void;
  select(key: string): Promise<void>;
  /** Counts work as under way, so closing waits for it. */
  track(work: Promise<void>): Promise<void>;
}

/** How long after a cut-off recording stops looking live the second look comes. */
const SECOND_LOOK_MS = 1_000;

export class Recovery {
  /** The unfinished recording the dialog asks about now. */
  readonly leftover = signal<Leftover | null>(null);
  readonly #host: RecoveryHost;
  /** The ones still to ask about after it. */
  #queue: Leftover[] = [];
  /** The ones this window has asked about, which the second look leaves alone. */
  readonly #asked = new Set<string>();
  #stopLooking: () => void = () => undefined;

  constructor(host: RecoveryHost) {
    this.#host = host;
  }

  /**
   * A folder opened: forget the last folder's, and look for this one's. A recording cut off a moment ago (the app
   * crashed and came right back) still looks like another window's, so a second look follows when it can't be.
   */
  check(library: Library): Promise<void> {
    this.#queue = [];
    this.leftover.value = null;
    this.#asked.clear();
    this.#stopLooking();
    // An unfinished recording in a read-only folder can't be saved, so there's nothing to offer.
    if (library.store.readOnly) return Promise.resolve();
    this.#stopLooking = after(LIVE_MS + SECOND_LOOK_MS, () => void this.#host.track(this.#find(library)));
    return this.#host.track(this.#find(library));
  }

  async #find(library: Library): Promise<void> {
    let found: Leftover[];
    try {
      const skip = new Set([...this.#host.ownSpools(), ...this.#asked]);
      found = await findLeftovers(library.store, this.#host.now(), skip);
    } catch (e) {
      this.#host.say(`Couldn’t check for unfinished recordings: ${message(e)}`, { tone: 'error' });
      return;
    }
    if (library !== this.#host.library() || found.length === 0) return;
    for (const { id } of found) this.#asked.add(id);
    this.#queue.push(...found);
    if (!this.leftover.peek()) this.#next();
  }

  #next(): void {
    this.leftover.value = this.#queue.shift() ?? null;
  }

  /** Save It: the unfinished recording becomes a memo; its spool goes. */
  save(): Promise<void> {
    return this.#answer(async (library, leftover) => {
      const host = this.#host;
      let key: string;
      try {
        key = await library.save(leftover.recording, host.timeZone ? { timeZone: host.timeZone } : {});
      } catch (e) {
        // The spool stays: the next start asks again.
        host.say(`Couldn’t save the unfinished recording: ${message(e)}`, { tone: 'error' });
        return;
      }
      // Tidied up before "Saved" shows, so the notice means it's all done.
      try {
        await removeLeftover(library.store, leftover);
      } catch (e) {
        await host.select(key);
        host.say(`Saved, but couldn’t tidy up the unfinished recording: ${message(e)}`, { tone: 'error' });
        return;
      }
      await host.select(key);
      host.say(`Saved “${library.find(key)?.title ?? 'the recording'}”.`);
    });
  }

  /** Discard: the unfinished recording goes to the trash, not away. */
  discard(): Promise<void> {
    return this.#answer(async (library, leftover) => {
      try {
        await trashLeftover(library.store, leftover, new Date(this.#host.now()), this.#host.timeZone);
        this.#host.say('Moved the unfinished recording to the trash.');
      } catch (e) {
        this.#host.say(`Couldn’t move the unfinished recording to the trash: ${message(e)}`, {
          tone: 'error',
        });
      }
    });
  }

  /** Escape: ask again on the next start. */
  later(): void {
    this.#queue = [];
    this.leftover.value = null;
  }

  #answer(work: (library: Library, leftover: Leftover) => Promise<void>): Promise<void> {
    const leftover = this.leftover.peek();
    const library = this.#host.library();
    if (!leftover || !library) return Promise.resolve();
    this.leftover.value = null;
    return this.#host.track(
      (async () => {
        await work(library, leftover);
        this.#next();
      })(),
    );
  }
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
