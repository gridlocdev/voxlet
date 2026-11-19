/**
 * The memos in the open folder (PRD §3): read through the store, kept as a signal, and new recordings saved into
 * it. The window never reads the folder any other way.
 */
import { batch, signal } from '@preact/signals';
import {
  buildMemos,
  localStamp,
  memoFolders,
  metadataPaths,
  newMemoFiles,
  newTitle,
  takenBases,
  type FolderFile,
  type Memo,
  type TrashItem,
} from '@voxlet/core';
import type { Recording } from '../audio/recorder.ts';
import {
  deleteForever,
  emptyOldTrash,
  listTrash,
  mendRenames,
  recoverMemo,
  renameMemo,
  trashMemo,
  trimMemo,
  untrimMemo,
  type RenameOptions,
  type TrimOptions,
  type Untrim,
} from './changes.ts';
import { makeFolder, moveMemo, removeFolder, renameFolder, type MoveOptions } from './folders.ts';
import { ConflictError, NotFoundError, decodeText, encodeText, type MemoStore } from '../platform/store.ts';

/** How many times saving picks another name when one appears under it meanwhile. */
const NAME_TRIES = 5;

export interface SaveOptions {
  /** `''` for Unfiled. */
  readonly folder?: string;
  /** For the file name's local time; the system's zone when left out. */
  readonly timeZone?: string;
  /** 0 to 0xffffff, for the memo's id; random when left out. */
  readonly random?: number;
  /** The new memo's title; the next free “New Recording” when left out. */
  readonly title?: string;
}

function randomId(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0]! & 0xffffff;
}

export class Library {
  readonly store: MemoStore;
  readonly memos = signal<readonly Memo[]>([]);
  readonly folders = signal<readonly string[]>([]);
  /** False until the first scan is in. */
  readonly loaded = signal(false);

  /** Metadata text by path, with the modified time it was read at: unchanged files aren't read again. */
  readonly #metadata = new Map<string, { modified: number; text: string }>();
  #scan = 0;
  /** Crash-cut renames are mended once per window (§8.2). */
  #mended = false;

  constructor(store: MemoStore) {
    this.store = store;
  }

  /** Reads the folder again (§3.4). A later call wins over one still running. */
  async refresh(): Promise<void> {
    const scan = ++this.#scan;
    const top = await this.store.list('');
    const dirs = memoFolders(top.filter((e) => e.kind === 'dir').map((e) => e.path));
    const inDirs = await Promise.all(dirs.map((d) => this.store.list(d)));
    const files: FolderFile[] = [...top, ...inDirs.flat()]
      .filter((e) => e.kind === 'file')
      .map((e) => ({ path: e.path, modified: e.modified }));
    const texts = new Map<string, string>();
    const modifiedAt = new Map(files.map((f) => [f.path, f.modified]));
    await Promise.all(
      metadataPaths(files).map(async (path) => {
        const modified = modifiedAt.get(path) ?? 0;
        const cached = this.#metadata.get(path);
        // A store that can't tell modified times (0) is read every time.
        if (cached && modified !== 0 && cached.modified === modified) {
          texts.set(path, cached.text);
          return;
        }
        const text = await this.store
          .read(path)
          .then((d) => decodeText(d.bytes))
          .catch((e: unknown) => {
            // Gone between the listing and the read: the next scan won't list it.
            console.warn(`Couldn’t read ${path}:`, e);
            return null;
          });
        if (text === null) return;
        texts.set(path, text);
        this.#metadata.set(path, { modified, text });
      }),
    );
    if (scan !== this.#scan) return;
    const memos = buildMemos(files, texts);
    if (!this.#mended) {
      this.#mended = true;
      if (await mendRenames(this.store, memos)) return this.refresh();
      if (scan !== this.#scan) return;
    }
    for (const path of this.#metadata.keys()) if (!texts.has(path)) this.#metadata.delete(path);
    batch(() => {
      this.memos.value = memos;
      this.folders.value = dirs;
      this.loaded.value = true;
    });
  }

  find(key: string): Memo | undefined {
    return this.memos.peek().find((m) => m.key === key);
  }

  /** A memo's audio. */
  async audio(memo: Memo): Promise<Uint8Array> {
    if (!memo.audioPath) throw new Error(`“${memo.title}” has no audio file.`);
    return (await this.store.read(memo.audioPath)).bytes;
  }

  /**
   * Saves a finished recording as a new memo (§3.1, §3.3): the audio first, then its metadata, each refused if
   * the name is taken meanwhile, so nothing is overwritten. Returns the new memo's key.
   */
  async save(recording: Recording, options: SaveOptions = {}): Promise<string> {
    const folder = options.folder ?? '';
    const title = options.title ?? newTitle(this.memos.peek().map((m) => m.title));
    for (let attempt = 0; ; attempt++) {
      const paths = (await this.store.list(folder)).map((e) => e.path);
      const files = newMemoFiles(
        {
          startedAt: recording.startedAt,
          stamp: localStamp(recording.startedAt, options.timeZone),
          title,
          mime: recording.mime,
          durationMs: recording.durationMs,
          peaks: recording.peaks,
          random: options.random ?? randomId(),
          folder,
        },
        takenBases(paths, folder),
      );
      try {
        await this.store.write(files.audioPath, recording.bytes, { create: true });
      } catch (e) {
        if (e instanceof ConflictError && e.reason === 'exists' && attempt < NAME_TRIES) continue;
        throw e;
      }
      // Once the audio is written the memo is saved: nothing after this may report it as failed, or saving it
      // again would make a copy.
      let key = files.meta.id;
      try {
        await this.store.write(files.metaPath, encodeText(files.metaText), { create: true });
      } catch (e) {
        // Without metadata it still lists, under its file name (§3.4).
        console.warn('Saved the audio without its details file:', e);
        key = files.audioPath;
      }
      try {
        await this.refresh();
      } catch (e) {
        console.warn('Saved, but couldn’t read the folder again:', e);
      }
      return key;
    }
  }

  /** The metadata text this window last read for `memo`, to tell whether it changed elsewhere (§10). */
  #known(memo: Memo): string | undefined {
    return memo.metaPath ? this.#metadata.get(memo.metaPath)?.text : undefined;
  }

  /** Renames a memo (§8.2); throws MemoChanged when it changed somewhere else. Returns its key. */
  async rename(memo: Memo, title: string, options: RenameOptions): Promise<string> {
    if (await renameMemo(this.store, memo, title, this.#known(memo), options)) await this.refresh();
    return memo.key;
  }

  /** Moves a memo to the trash (§9). */
  async trash(memo: Memo, now: Date): Promise<TrashItem> {
    const item = await trashMemo(this.store, memo, now);
    await this.refresh();
    return item;
  }

  /** What is in the trash, newest first. */
  trashed(now: Date): Promise<TrashItem[]> {
    return listTrash(this.store, now);
  }

  /** Puts a trashed memo back (§9); returns its key. */
  async recover(item: TrashItem): Promise<string> {
    const key = await recoverMemo(this.store, item);
    await this.refresh();
    return key;
  }

  deleteForever(item: TrashItem): Promise<void> {
    return deleteForever(this.store, item);
  }

  /** Empties trash older than 30 days (§9). */
  purgeTrash(now: Date): Promise<number> {
    return emptyOldTrash(this.store, now);
  }

  /** Trims a memo's audio (§7); what Undo needs comes back. */
  async trim(memo: Memo, startMs: number, endMs: number, options: TrimOptions): Promise<Untrim> {
    const untrim = await trimMemo(this.store, memo, startMs, endMs, this.#known(memo), options);
    await this.refresh();
    return untrim;
  }

  async untrim(memo: Memo, untrim: Untrim, now: Date): Promise<void> {
    await untrimMemo(this.store, memo, untrim, now);
    await this.refresh();
  }

  /** Moves a memo into `folder` (§11), `''` for Unfiled; throws MemoChanged when it changed elsewhere. */
  async move(memo: Memo, folder: string, options: MoveOptions): Promise<void> {
    if (await moveMemo(this.store, memo, folder, this.#known(memo), options)) await this.refresh();
  }

  /** New Folder (§11); returns its name. */
  async makeFolder(name?: string): Promise<string> {
    const made = await makeFolder(this.store, name);
    await this.refresh();
    return made;
  }

  /** Rename Folder (§11); returns the name it has now. */
  async renameFolder(from: string, typed: string): Promise<string> {
    const name = await renameFolder(this.store, from, typed);
    if (name !== from) await this.refresh();
    return name;
  }

  /**
   * Delete Folder (§11): its memos go to the trash, then the folder goes if nothing else is in it. Says which
   * memos went and whether the folder did.
   */
  async deleteFolder(folder: string, now: Date): Promise<{ items: TrashItem[]; removed: boolean }> {
    const items: TrashItem[] = [];
    try {
      for (const memo of this.memos.peek().filter((m) => m.folder === folder))
        items.push(await trashMemo(this.store, memo, now));
      return { items, removed: await removeFolder(this.store, folder) };
    } finally {
      await this.refresh();
    }
  }

  /** Undoes Delete Folder: the folder again, and its memos back from the trash. */
  async restoreFolder(folder: string, items: readonly TrashItem[]): Promise<void> {
    try {
      await this.store.makeDir(folder);
    } catch (e) {
      if (!(e instanceof ConflictError)) throw e;
    }
    try {
      for (const item of items) await recoverMemo(this.store, item);
    } finally {
      await this.refresh();
    }
  }

  /** Removes an empty folder: Undo of New Folder. */
  async removeEmptyFolder(folder: string): Promise<void> {
    try {
      await this.store.removeDir(folder);
    } catch (e) {
      if (!(e instanceof NotFoundError)) throw e;
    }
    await this.refresh();
  }
}
