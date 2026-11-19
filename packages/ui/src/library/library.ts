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
} from '@voxlet/core';
import type { Recording } from '../audio/recorder.ts';
import { ConflictError, decodeText, encodeText, type MemoStore } from '../platform/store.ts';

/** How many times saving picks another name when one appears under it meanwhile. */
const NAME_TRIES = 5;

export interface SaveOptions {
  /** `''` for Unfiled. */
  readonly folder?: string;
  /** For the file name's local time; the system's zone when left out. */
  readonly timeZone?: string;
  /** 0 to 0xffffff, for the memo's id; random when left out. */
  readonly random?: number;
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
    for (const path of this.#metadata.keys()) if (!texts.has(path)) this.#metadata.delete(path);
    batch(() => {
      this.memos.value = buildMemos(files, texts);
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
    const title = newTitle(this.memos.peek().map((m) => m.title));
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
}
