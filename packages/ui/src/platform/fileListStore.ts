import { NotFoundError, versionOf, type Entry, type FileData, type MemoStore } from './store.ts';

/** Why a folder picked with the file input can't be changed (PRD §18). */
export const READ_ONLY_FOLDER =
  'This browser can only read a folder you pick, so this one is open read-only. To record or change memos here, use the Voxlet desktop app or the NAS server.';

/** Names that are never memos and are left out wherever they are in the tree: system and sync clutter. */
const SKIPPED = new Set(['.DS_Store', '.git', '@eaDir', 'Thumbs.db', 'desktop.ini']);

/**
 * A memo folder picked with `<input type="file" webkitdirectory>`, the way Firefox and Safari open a folder
 * (PRD §18): a read-only snapshot of its files, forgotten when the page closes. Paths come from each file's
 * `webkitRelativePath` without its first part, the folder's own name, so they match every other store's.
 */
export class FileListStore implements MemoStore {
  readonly kind = 'browser' as const;
  readonly name: string;
  readonly isPrivate = false;
  readonly readOnly = READ_ONLY_FOLDER;
  readonly #files = new Map<string, File>();
  /** Every folder that holds a file, at any depth (`''` is the folder itself). */
  readonly #dirs = new Set<string>(['']);

  constructor(files: Iterable<File>) {
    let name = '';
    for (const file of files) {
      const [top = '', ...parts] = file.webkitRelativePath.split('/');
      name ||= top;
      if (parts.length === 0 || parts.some((p) => !p || SKIPPED.has(p))) continue;
      this.#files.set(parts.join('/'), file);
      for (let i = 1; i < parts.length; i++) this.#dirs.add(parts.slice(0, i).join('/'));
    }
    this.name = name || 'Memos';
  }

  list(dir: string): Promise<Entry[]> {
    const prefix = dir ? `${dir}/` : '';
    const entries: Entry[] = [];
    for (const path of this.#dirs) {
      if (path && isChild(path, prefix))
        entries.push({ path, name: path.slice(prefix.length), kind: 'dir', size: 0, modified: 0 });
    }
    for (const [path, file] of this.#files) {
      if (isChild(path, prefix))
        entries.push({ path, name: file.name, kind: 'file', size: file.size, modified: file.lastModified });
    }
    return Promise.resolve(entries);
  }

  async read(path: string): Promise<FileData> {
    const file = this.#files.get(path);
    if (!file) throw new NotFoundError(path);
    const bytes = new Uint8Array(await file.arrayBuffer());
    return { bytes, version: await versionOf(bytes) };
  }

  write(): Promise<string> {
    return this.#refuse();
  }

  move(): Promise<void> {
    return this.#refuse();
  }

  remove(): Promise<void> {
    return this.#refuse();
  }

  makeDir(): Promise<void> {
    return this.#refuse();
  }

  removeDir(): Promise<void> {
    return this.#refuse();
  }

  #refuse(): Promise<never> {
    return Promise.reject(new Error(this.readOnly));
  }
}

/** `path` is directly inside the folder whose paths start with `prefix`. */
function isChild(path: string, prefix: string): boolean {
  return path.startsWith(prefix) && !path.slice(prefix.length).includes('/');
}

/** True when this browser can pick a folder with the file input. */
export const canPickFolderFiles = (): boolean =>
  typeof HTMLInputElement !== 'undefined' && 'webkitdirectory' in HTMLInputElement.prototype;
