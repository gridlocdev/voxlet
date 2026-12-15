/**
 * Changing memos from the window (PRD §8, §9, §10, §13): rename in place, delete to the trash, Recently Deleted,
 * the conflict dialog, and undo and redo.
 */
import { signal } from '@preact/signals';
import { TRIM_MIN_MS, type Memo, type MemoMetadata, type TrashItem } from '@voxlet/core';
import { MemoChanged, differences, type Library, type Untrim } from '@voxlet/ui';
import type { Notice } from './host.ts';

/** Undo steps kept (§13). */
const UNDO_LIMIT = 50;

/** What edits need from the window. */
export interface EditsHost {
  library(): Library | null;
  now(): number;
  readonly timeZone: string | undefined;
  say(text: string, options?: Omit<Notice, 'text'>): void;
  selected(): string | null;
  select(key: string | null): Promise<void>;
  /** The selected memo's length as the player knows it, or 0. */
  durationMs(): number;
  /** Keeps playback between two points (the trim view), or anywhere again with null. */
  limitPlayback(range: { startMs: number; endMs: number } | null): void;
  /** Counts work as under way, so closing waits for it. */
  track(work: Promise<void>): Promise<void>;
}

/** The trim view (§7): the memo and the range kept. */
export interface TrimRange {
  readonly key: string;
  readonly durationMs: number;
  readonly startMs: number;
  readonly endMs: number;
}

/** The conflict dialog (§10): this window's change, and what is on disk now. */
export interface Conflict {
  readonly memo: Memo;
  /** On disk now; null when it was deleted. */
  readonly theirs: MemoMetadata | null;
  /** What differs, in words. */
  readonly what: readonly string[];
  /** The title this window wanted. */
  readonly title: string;
}

/** One undoable change (§13). */
export interface Step {
  readonly label: string;
  readonly undo: () => Promise<void>;
  readonly redo: () => Promise<void>;
}

export class Edits {
  /** The memo whose title is being edited in place. */
  readonly renaming = signal<string | null>(null);
  readonly conflict = signal<Conflict | null>(null);
  /** Recently Deleted, newest first; read when the dialog opens. */
  readonly trash = signal<readonly TrashItem[]>([]);
  #trashLoad = 0;
  /** Delete Now asks first. */
  readonly confirmForever = signal<TrashItem | null>(null);
  readonly trim = signal<TrimRange | null>(null);
  readonly canUndo = signal(false);
  readonly canRedo = signal(false);

  readonly #host: EditsHost;
  #undo: Step[] = [];
  #redo: Step[] = [];

  constructor(host: EditsHost) {
    this.#host = host;
  }

  /** A folder opened: its undo steps start empty, and its old trash goes (§9). */
  opened(library: Library): Promise<void> {
    this.#undo = [];
    this.#redo = [];
    this.#steps();
    this.renaming.value = null;
    this.conflict.value = null;
    this.#setTrim(null);
    // A read-only folder keeps its trash as it is.
    if (library.store.readOnly) return Promise.resolve();
    return this.#host.track(
      library
        .purgeTrash(new Date(this.#host.now()))
        .then(() => undefined)
        .catch((e: unknown) => this.#host.say(`Couldn’t empty old trash: ${message(e)}`, { tone: 'error' })),
    );
  }

  // ── Rename (§8) ─────────────────────────────────────────────────────────

  /** Enter: edit the selected memo's title in place. */
  startRename(): void {
    const key = this.#host.selected();
    const memo = key ? this.#host.library()?.find(key) : undefined;
    if (memo?.status === 'ok') this.renaming.value = memo.key;
  }

  cancelRename(): void {
    this.renaming.value = null;
  }

  /** Enter in the title field. */
  finishRename(title: string): Promise<void> {
    const key = this.renaming.peek();
    this.renaming.value = null;
    const memo = key ? this.#host.library()?.find(key) : undefined;
    if (!memo || !title.trim() || title.trim() === memo.title) return Promise.resolve();
    return this.#host.track(this.#rename(memo, title, true).then(() => undefined));
  }

  async #rename(memo: Memo, title: string, record: boolean, force = false): Promise<boolean> {
    const library = this.#host.library();
    if (!library) return false;
    const before = memo.title;
    try {
      await library.rename(memo, title, {
        now: new Date(this.#host.now()),
        timeZone: this.#host.timeZone,
        force,
      });
    } catch (e) {
      if (e instanceof MemoChanged && memo.meta) {
        this.conflict.value = { memo, theirs: e.theirs, what: differences(memo.meta, e.theirs), title };
        return false;
      }
      this.#host.say(`Couldn’t rename “${before}”: ${message(e)}`, { tone: 'error' });
      return false;
    }
    if (record) {
      const key = memo.key;
      const after = library.find(key)?.title ?? title;
      this.#push({
        label: 'Rename',
        undo: () => this.#renameKey(key, before),
        redo: () => this.#renameKey(key, after),
      });
    }
    return true;
  }

  async #renameKey(key: string, title: string): Promise<void> {
    const memo = this.#host.library()?.find(key);
    if (!memo) throw new Error('the memo is gone');
    if (!(await this.#rename(memo, title, false))) throw new Error('it was not renamed');
  }

  // ── Conflicts (§10) ─────────────────────────────────────────────────────

  /** Keep Both (the default): this window's version becomes a new memo, "<title> copy". */
  keepBoth(): Promise<void> {
    return this.#answer(async (library, c) => {
      const meta = c.memo.meta!;
      const bytes = await library.audio(c.memo);
      const key = await library.save(
        {
          bytes,
          mime: meta.mime,
          startedAt: new Date(meta.created),
          durationMs: meta.durationMs,
          peaks: meta.peaks,
          ...(meta.source ? { source: meta.source } : {}),
        },
        {
          folder: c.memo.folder,
          title: `${c.title} copy`,
          ...(this.#host.timeZone ? { timeZone: this.#host.timeZone } : {}),
        },
      );
      await this.#host.select(key);
    });
  }

  /** Keep Mine: this window's change goes ahead over the other. */
  keepMine(): Promise<void> {
    return this.#answer(async (_, c) => {
      if (!c.theirs) throw new Error('it was deleted');
      await this.#rename(c.memo, c.title, true, true);
    });
  }

  /** Use Theirs: drop this window's change and show what is on disk. */
  useTheirs(): Promise<void> {
    return this.#answer((library) => library.refresh());
  }

  #answer(work: (library: Library, conflict: Conflict) => Promise<void>): Promise<void> {
    const conflict = this.conflict.peek();
    const library = this.#host.library();
    this.conflict.value = null;
    if (!conflict || !library) return Promise.resolve();
    return this.#host.track(
      work(library, conflict)
        .then(() => library.refresh())
        .catch((e: unknown) => this.#host.say(`Couldn’t keep the change: ${message(e)}`, { tone: 'error' })),
    );
  }

  // ── Delete and trash (§9) ───────────────────────────────────────────────

  /** ⌘⌫: the selected memo goes to the trash; the next one down is selected. */
  delete(): Promise<void> {
    const library = this.#host.library();
    const key = this.#host.selected();
    const memo = key && library ? library.find(key) : undefined;
    if (!library || !memo) return Promise.resolve();
    const memos = library.memos.peek();
    const at = memos.indexOf(memo);
    const next = memos[at + 1] ?? memos[at - 1] ?? null;
    return this.#host.track(
      (async () => {
        let item: TrashItem;
        try {
          item = await this.#trash(memo);
        } catch (e) {
          this.#host.say(`Couldn’t delete “${memo.title}”: ${message(e)}`, { tone: 'error' });
          return;
        }
        await this.#host.select(next?.key ?? null);
        let trashed = item;
        this.#push({
          label: 'Delete',
          undo: async () => {
            await this.#recover(trashed);
          },
          redo: async () => {
            const back = this.#host.library()?.find(memo.key);
            if (!back) throw new Error('the memo is gone');
            trashed = await this.#trash(back);
          },
        });
        this.#host.say(`Deleted “${memo.title}”.`, {
          action: { label: 'Undo', run: () => void this.undo() },
        });
      })(),
    );
  }

  #trash(memo: Memo): Promise<TrashItem> {
    const library = this.#host.library();
    if (!library) return Promise.reject(new Error('no memo folder is open'));
    return library.trash(memo, new Date(this.#host.now()));
  }

  async #recover(item: TrashItem): Promise<string> {
    const library = this.#host.library();
    if (!library) throw new Error('no memo folder is open');
    const key = await library.recover(item);
    await this.#host.select(key);
    return key;
  }

  /** Recently Deleted opened: read the trash, once a deletion still under way is in it. */
  openTrash(changes: readonly Promise<void>[]): Promise<void> {
    return Promise.all(changes).then(() => this.loadTrash());
  }

  /** Reads the trash. A later call wins over one still reading. */
  async loadTrash(): Promise<void> {
    const library = this.#host.library();
    if (!library) return;
    const load = ++this.#trashLoad;
    try {
      const items = await library.trashed(new Date(this.#host.now()));
      if (load === this.#trashLoad) this.trash.value = items;
    } catch (e) {
      this.#host.say(`Couldn’t read the trash: ${message(e)}`, { tone: 'error' });
    }
  }

  recover(item: TrashItem): Promise<void> {
    return this.#host.track(
      (async () => {
        try {
          await this.#recover(item);
          this.#host.say(`Recovered “${item.title}”.`);
        } catch (e) {
          this.#host.say(`Couldn’t recover “${item.title}”: ${message(e)}`, { tone: 'error' });
        }
        await this.loadTrash();
      })(),
    );
  }

  /** Delete Now, after the user said yes. */
  deleteForever(): Promise<void> {
    const item = this.confirmForever.peek();
    this.confirmForever.value = null;
    const library = this.#host.library();
    if (!item || !library) return Promise.resolve();
    return this.#host.track(
      (async () => {
        try {
          await library.deleteForever(item);
          this.#host.say(`Deleted “${item.title}” forever.`);
        } catch (e) {
          this.#host.say(`Couldn’t delete “${item.title}”: ${message(e)}`, { tone: 'error' });
        }
        await this.loadTrash();
      })(),
    );
  }

  // ── Trim (§7) ───────────────────────────────────────────────────────────

  /** ⌘T: the trim view over the player, keeping the whole memo to start with. ⌘T again closes it. */
  startTrim(): void {
    if (this.trim.peek()) return this.cancelTrim();
    const key = this.#host.selected();
    const memo = key ? this.#host.library()?.find(key) : undefined;
    if (!memo || memo.status !== 'ok') return;
    if (!memo.audioPath?.toLowerCase().endsWith('.webm')) {
      this.#host.say('Trim works on WebM memos.');
      return;
    }
    const durationMs = this.#host.durationMs() || memo.durationMs;
    if (durationMs < TRIM_MIN_MS) {
      this.#host.say('This memo is too short to trim.');
      return;
    }
    this.#setTrim({ key: memo.key, durationMs, startMs: 0, endMs: durationMs });
  }

  /** Moves a handle; the other one stays at least half a second away. */
  setTrim(edge: 'start' | 'end', ms: number): void {
    const t = this.trim.peek();
    if (!t) return;
    this.#setTrim(
      edge === 'start'
        ? { ...t, startMs: Math.max(0, Math.min(ms, t.endMs - TRIM_MIN_MS)) }
        : { ...t, endMs: Math.min(t.durationMs, Math.max(ms, t.startMs + TRIM_MIN_MS)) },
    );
  }

  cancelTrim(): void {
    this.#setTrim(null);
  }

  /** The trim view's range, which playback stays inside while it is open. */
  #setTrim(range: TrimRange | null): void {
    this.trim.value = range;
    this.#host.limitPlayback(range);
  }

  /** Trim: keeps the range; the audio from before goes to the trash. */
  saveTrim(): Promise<void> {
    const t = this.trim.peek();
    this.#setTrim(null);
    const memo = t ? this.#host.library()?.find(t.key) : undefined;
    if (!t || !memo) return Promise.resolve();
    return this.#host.track(
      (async () => {
        let untrim = await this.#trim(memo.key, t.startMs, t.endMs, true);
        if (!untrim) return;
        this.#push({
          label: 'Trim',
          undo: async () => {
            const now = this.#memo(memo.key);
            await this.#host.library()!.untrim(now, untrim!, new Date(this.#host.now()));
            await this.#host.select(memo.key);
          },
          redo: async () => {
            untrim = await this.#trim(memo.key, t.startMs, t.endMs, false);
            if (!untrim) throw new Error('it was not trimmed');
          },
        });
        this.#host.say(`Trimmed “${memo.title}”.`, {
          action: { label: 'Undo', run: () => void this.undo() },
        });
      })(),
    );
  }

  async #trim(key: string, startMs: number, endMs: number, say: boolean): Promise<Untrim | null> {
    const library = this.#host.library();
    const memo = library?.find(key);
    if (!library || !memo) return null;
    try {
      const untrim = await library.trim(memo, startMs, endMs, {
        now: new Date(this.#host.now()),
        ...(this.#host.timeZone ? { timeZone: this.#host.timeZone } : {}),
      });
      await this.#host.select(key);
      return untrim;
    } catch (e) {
      if (e instanceof MemoChanged) {
        this.#host.say(`“${memo.title}” changed somewhere else. Trim it again.`, { tone: 'error' });
        await library.refresh();
      } else if (say) this.#host.say(`Couldn’t trim “${memo.title}”: ${message(e)}`, { tone: 'error' });
      else throw e;
      return null;
    }
  }

  #memo(key: string): Memo {
    const memo = this.#host.library()?.find(key);
    if (!memo) throw new Error('the memo is gone');
    return memo;
  }

  // ── Undo (§13) ──────────────────────────────────────────────────────────

  /** A change made elsewhere in the window (folders, moves) goes on the same undo stack. */
  record(step: Step): void {
    this.#push(step);
  }

  #push(step: Step): void {
    this.#undo = [...this.#undo, step].slice(-UNDO_LIMIT);
    this.#redo = [];
    this.#steps();
  }

  #steps(): void {
    this.canUndo.value = this.#undo.length > 0;
    this.canRedo.value = this.#redo.length > 0;
  }

  /** ⌘Z. A step that can't be undone any more (its memo is gone) is dropped with a notice. */
  undo(): Promise<void> {
    const step = this.#undo.pop();
    this.#steps();
    if (!step) return Promise.resolve();
    return this.#host.track(
      step.undo().then(
        () => {
          this.#redo.push(step);
          this.#steps();
        },
        (e: unknown) =>
          this.#host.say(`Couldn’t undo ${step.label.toLowerCase()}: ${message(e)}`, { tone: 'error' }),
      ),
    );
  }

  /** ⇧⌘Z. */
  redo(): Promise<void> {
    const step = this.#redo.pop();
    this.#steps();
    if (!step) return Promise.resolve();
    return this.#host.track(
      step.redo().then(
        () => {
          this.#undo.push(step);
          this.#steps();
        },
        (e: unknown) =>
          this.#host.say(`Couldn’t redo ${step.label.toLowerCase()}: ${message(e)}`, { tone: 'error' }),
      ),
    );
  }
}

export function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
