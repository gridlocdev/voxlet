/**
 * Reading and writing files on disk for the desktop app, the NAS server and the CLI (PRD §3.4). Saves are
 * atomic: a temp file, flushed, renamed over the target, then the folder flushed.
 */
import { createHash, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, readFile, realpath, rename, rm } from 'node:fs/promises';
import path from 'node:path';

/** What a read found: the text and its version, or nulls when there is no file. */
export interface TextFileRead {
  readonly text: string | null;
  readonly version: string | null;
}

/** A file's version: the SHA-256 of its bytes (text as UTF-8), in hex (PRD §3.5). */
export function versionOf(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

function errorCode(e: unknown): string | undefined {
  return (e as NodeJS.ErrnoException).code;
}

export async function readTextFile(file: string): Promise<TextFileRead> {
  try {
    const text = await readFile(file, 'utf8');
    return { text, version: versionOf(text) };
  } catch (e) {
    if (errorCode(e) === 'ENOENT') return { text: null, version: null };
    throw e;
  }
}

/** The file a path really names: a symlink's target, so saving replaces the target and keeps the link. */
export async function realFile(file: string): Promise<string> {
  try {
    return await realpath(file);
  } catch (e) {
    if (errorCode(e) === 'ENOENT') return file;
    throw e;
  }
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Windows refuses a rename while another program (a virus scanner, a sync client) has the file open. */
async function renameRetrying(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await rename(from, to);
    } catch (e) {
      const code = errorCode(e);
      const busy = code === 'EPERM' || code === 'EBUSY' || code === 'EACCES';
      if (process.platform !== 'win32' || !busy || attempt >= 6) throw e;
      await sleep(20 * 2 ** attempt);
    }
  }
}

/** Our own temp files, `.<name>.<12 hex>.tmp`: never listed, and left by a crash at worst. */
export const TEMP_FILE = /^\..+\.[0-9a-f]{12}\.tmp$/;

/** Errors from making a hard link that mean the file system can't, not that the name is taken. */
const CANNOT_LINK = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV', 'EMLINK']);

/** A new file's name, given to the finished temp file only if nothing has that name: never over another file. */
async function placeNew(tmp: string, target: string): Promise<void> {
  try {
    await link(tmp, target);
  } catch (e) {
    if (!CANNOT_LINK.has(errorCode(e) ?? '')) throw e;
    // No hard links here (FAT, some network shares): check, then rename, which a program racing us could beat.
    if (await lstat(target).catch(() => null))
      throw Object.assign(new Error(`${path.basename(target)} already exists`), { code: 'EEXIST' });
    await renameRetrying(tmp, target);
    return;
  }
  await rm(tmp, { force: true });
}

/**
 * Writes `data` (text as UTF-8, or bytes) to `file` atomically, creating the folder if needed. A symlinked file
 * keeps its link: the data replaces the file the link points at. With `exclusive`, the file must be new: a file
 * that has the name by then, whatever made it, is left alone and the write fails with `EEXIST`.
 */
export async function writeAtomic(
  file: string,
  data: string | Uint8Array,
  opts: { readonly exclusive?: boolean } = {},
): Promise<void> {
  const target = await realFile(file);
  const dir = path.dirname(target);
  await mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(target)}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    const handle = await open(tmp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o644);
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (opts.exclusive) await placeNew(tmp, target);
    else await renameRetrying(tmp, target);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
  await syncFolder(dir);
}

/** Errors from flushing a folder that mean the file system can't do it, not that the save failed. */
const CANNOT_FLUSH_FOLDER = new Set(['EINVAL', 'ENOTSUP', 'EISDIR', 'EBADF', 'EPERM', 'EACCES']);

/**
 * Flushes a folder so a change in it survives a crash. It runs after the change has happened, so it never
 * throws: a failure would report a save, move or delete that did happen as failed, and the caller would do it
 * again. Windows can't open folders, and some file systems (network shares, FAT) can't flush them; those return
 * quietly, and any other error is logged.
 */
export async function syncFolder(dir: string): Promise<void> {
  if (process.platform === 'win32') return;
  const failed = (e: unknown) => {
    if (!CANNOT_FLUSH_FOLDER.has(errorCode(e) ?? '')) console.warn(`Couldn’t flush the folder ${dir}:`, e);
  };
  const handle = await open(dir, 'r').catch(failed);
  if (!handle) return;
  await handle.sync().catch(failed);
  await handle.close().catch(failed);
}
