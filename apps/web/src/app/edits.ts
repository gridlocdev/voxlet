/**
 * Changing memos from the window (PRD §8, §9, §10, §13): rename in place, delete to the trash, Recently Deleted,
 * the conflict dialog, and undo and redo.
 */
import { signal } from '@preact/signals';
import type { Memo, MemoMetadata, TrashItem } from '@voxlet/core';
import { MemoChanged, differences, type Library } from '@voxlet/ui';
import type { Notice } from './controller.ts';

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
  /** Counts work as under way, so closing waits for it. */
  track(work: Promise<void>): Promise<void>;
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

interface Step {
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
  /** Delete Now asks first. */
  readonly confirmForever = signal<TrashItem | null>(null);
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

  /** Recently Deleted opened: read the trash. */
  async loadTrash(): Promise<void> {
    const library = this.#host.library();
    if (!library) return;
    try {
      this.trash.value = await library.trashed(new Date(this.#host.now()));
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

  // ── Undo (§13) ──────────────────────────────────────────────────────────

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

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
