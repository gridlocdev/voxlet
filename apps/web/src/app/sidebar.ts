/**
 * The sidebar and search (PRD §6.1, §11, §16): which folder the list shows, the search over it, and the folder
 * changes made from the window (new, rename, delete, move), each with an Undo step (§13).
 */
import { computed, signal, type ReadonlySignal } from '@preact/signals';
import { matchesWords, searchWords, type Memo, type TrashItem } from '@voxlet/core';
import { MemoChanged, type Library } from '@voxlet/ui';
import type { Notice } from './host.ts';
import { message, type Step } from './edits.ts';

/** What the list shows: every memo, the ones in no folder, or one folder's. */
export type View =
  | { readonly kind: 'all' }
  | { readonly kind: 'unfiled' }
  | { readonly kind: 'folder'; readonly name: string };

export const ALL: View = { kind: 'all' };
export const UNFILED: View = { kind: 'unfiled' };
export const folderView = (name: string): View => ({ kind: 'folder', name });

/** Delete Folder asks first (§11). */
export interface FolderDeletion {
  readonly folder: string;
  readonly count: number;
}

/** What the sidebar needs from the window. */
export interface SidebarHost {
  library(): Library | null;
  readonly memos: ReadonlySignal<readonly Memo[]>;
  /** Each memo's transcript text, by key: search reads it too (§16). */
  readonly transcripts: ReadonlySignal<ReadonlyMap<string, string>>;
  now(): number;
  say(text: string, options?: Omit<Notice, 'text'>): void;
  selected(): string | null;
  select(key: string | null): Promise<void>;
  record(step: Step): void;
  /** ⌘Z, for a notice's Undo button. */
  undo(): void;
  track(work: Promise<void>): Promise<void>;
}

const inView = (memo: Memo, view: View) =>
  view.kind === 'all' || (view.kind === 'unfiled' ? memo.folder === '' : memo.folder === view.name);

export class Sidebar {
  readonly view = signal<View>(ALL);
  /** The search box (§16). */
  readonly query = signal('');
  /** The folder whose name is being edited in place. */
  readonly renaming = signal<string | null>(null);
  readonly confirmDelete = signal<FolderDeletion | null>(null);
  /** The memos the list shows: the view's, then the search's. */
  readonly visible: ReadonlySignal<readonly Memo[]>;

  readonly #host: SidebarHost;

  constructor(host: SidebarHost) {
    this.#host = host;
    this.visible = computed(() => {
      const view = this.view.value;
      const words = searchWords(this.query.value);
      const texts = host.transcripts.value;
      return host.memos.value.filter(
        (m) => inView(m, view) && matchesWords(words, m.title, texts.get(m.key) ?? ''),
      );
    });
  }

  /** A folder opened: back to All Recordings, no search. */
  opened(): void {
    this.view.value = ALL;
    this.query.value = '';
    this.renaming.value = null;
    this.confirmDelete.value = null;
  }

  /** The folder the open view names, if it names one. */
  get folder(): string | null {
    const view = this.view.peek();
    return view.kind === 'folder' ? view.name : null;
  }

  /** Where New Recording saves (§5.1): the selected folder, or Unfiled. */
  recordFolder(): string {
    return this.folder ?? '';
  }

  show(view: View): void {
    this.view.value = view;
  }

  /** A folder renamed or gone elsewhere: the list falls back to All Recordings. */
  #follow(library: Library): void {
    const name = this.folder;
    if (name !== null && !library.folders.peek().includes(name)) this.view.value = ALL;
  }

  // ── Folders (§11) ───────────────────────────────────────────────────────

  /** ⌘⇧N: a folder named “New Folder” (numbered), shown and named in place. */
  newFolder(): Promise<void> {
    return this.#run('make the folder', async (library) => {
      const name = await library.makeFolder();
      this.view.value = folderView(name);
      this.renaming.value = name;
      this.#host.record({
        label: 'New Folder',
        undo: async () => {
          await library.removeEmptyFolder(name);
          this.#follow(library);
        },
        redo: async () => {
          await library.makeFolder(name);
        },
      });
    });
  }

  startRename(): void {
    const name = this.folder;
    if (name !== null) this.renaming.value = name;
  }

  cancelRename(): void {
    this.renaming.value = null;
  }

  /** Enter in the folder's name field. */
  finishRename(typed: string): Promise<void> {
    const from = this.renaming.peek();
    this.renaming.value = null;
    if (from === null) return Promise.resolve();
    return this.#run(`rename “${from}”`, async (library) => {
      const to = await this.#rename(library, from, typed);
      if (to === from) return;
      this.#host.record({
        label: 'Rename Folder',
        undo: () => this.#rename(library, to, from).then(() => undefined),
        redo: () => this.#rename(library, from, to).then(() => undefined),
      });
    });
  }

  async #rename(library: Library, from: string, typed: string): Promise<string> {
    const to = await library.renameFolder(from, typed);
    if (to !== from && this.folder === from) this.view.value = folderView(to);
    return to;
  }

  /** Delete Folder: asks “Delete <folder> and its N recordings?” first. */
  askDelete(): void {
    const folder = this.folder;
    if (folder === null) return;
    const count = this.#host.memos.peek().filter((m) => m.folder === folder).length;
    this.confirmDelete.value = { folder, count };
  }

  /** The user said yes: its memos to the trash, then the folder. */
  deleteFolder(): Promise<void> {
    const asked = this.confirmDelete.peek();
    this.confirmDelete.value = null;
    if (!asked) return Promise.resolve();
    const { folder } = asked;
    return this.#run(`delete “${folder}”`, async (library) => {
      let items = await this.#delete(library, folder);
      this.#host.record({
        label: 'Delete Folder',
        undo: async () => {
          await library.restoreFolder(folder, items);
          this.view.value = folderView(folder);
        },
        redo: async () => {
          items = await this.#delete(library, folder);
        },
      });
    });
  }

  async #delete(library: Library, folder: string): Promise<TrashItem[]> {
    const { items, removed } = await library.deleteFolder(folder, new Date(this.#host.now()));
    if (removed) {
      this.view.value = ALL;
      this.#host.say(`Deleted “${folder}”.`, { action: { label: 'Undo', run: () => this.#host.undo() } });
    } else
      this.#host.say(
        `Moved the recordings in “${folder}” to Recently Deleted; it has other files, so it stays.`,
      );
    await this.#host.select(null);
    return items;
  }

  // ── Moving (§11) ────────────────────────────────────────────────────────

  /**
   * Move to Folder…, or a row dropped on a folder: the memo's files move there (`''` for Unfiled). With `create`,
   * the folder is made first (Move to Folder… with a name no folder has), and Undo removes it again.
   */
  move(key: string, typed: string, options: { readonly create?: boolean } = {}): Promise<void> {
    const library = this.#host.library();
    const memo = library?.find(key);
    if (!library || !memo || (!options.create && memo.folder === typed)) return Promise.resolve();
    const visible = this.visible.peek();
    const at = visible.indexOf(memo);
    const from = memo.folder;
    return this.#run(`move “${memo.title}”`, async () => {
      const folder = options.create ? await library.makeFolder(typed) : typed;
      await this.#move(library, key, folder);
      // Moved out of the list on screen: the next one down is selected, as after a delete.
      if (this.#host.selected() === key && !this.visible.peek().some((m) => m.key === key)) {
        const next = visible[at + 1] ?? visible[at - 1] ?? null;
        await this.#host.select(next?.key ?? null);
      }
      this.#host.say(`Moved “${memo.title}” to ${folder ? `“${folder}”` : 'Unfiled'}.`, {
        action: { label: 'Undo', run: () => this.#host.undo() },
      });
      this.#host.record({
        label: 'Move',
        undo: async () => {
          await this.#move(library, key, from);
          if (!options.create) return;
          await library.removeEmptyFolder(folder);
          this.#follow(library);
        },
        redo: async () => {
          if (options.create) await library.makeFolder(folder);
          await this.#move(library, key, folder);
        },
      });
    });
  }

  async #move(library: Library, key: string, folder: string): Promise<void> {
    const memo = library.find(key);
    if (!memo) throw new Error('the memo is gone');
    await library.move(memo, folder, { now: new Date(this.#host.now()) });
  }

  #run(what: string, work: (library: Library) => Promise<void>): Promise<void> {
    const library = this.#host.library();
    if (!library) return Promise.resolve();
    return this.#host.track(
      work(library).catch(async (e: unknown) => {
        const why = e instanceof MemoChanged ? 'it changed somewhere else; try again' : message(e);
        this.#host.say(`Couldn’t ${what}: ${why}`, { tone: 'error' });
        await library.refresh().catch((r: unknown) => console.warn('Couldn’t read the folder again:', r));
        this.#follow(library);
      }),
    );
  }
}
