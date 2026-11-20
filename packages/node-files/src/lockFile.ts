/**
 * Lock files (PRD §3.4): `.<name>.lock` beside a file while a save checks its version and writes, so the desktop
 * app, the NAS server and the CLI never check and write one file at once. The holder touches it every few seconds,
 * so a lock older than 10 s was left by a process that died, and is taken over.
 */
import { constants } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { link, open, rename, rm, stat, utimes } from 'node:fs/promises';
import path from 'node:path';
import { sleep } from './atomic.ts';
import { FolderError } from './errors.ts';

export const LOCK_STALE_MS = 10_000;
/** How long a save waits for another's lock before giving up. */
export const LOCK_WAIT_MS = 12_000;
/** `.<name>.lock`: never listed. */
export const LOCK_FILE = /^\..+\.lock$/;

export function lockPathOf(file: string): string {
  return path.join(path.dirname(file), `.${path.basename(file)}.lock`);
}

const isCode = (e: unknown, code: string) => (e as NodeJS.ErrnoException).code === code;

/** Runs `fn` holding the lock file for `file`. The folder must exist. */
export async function withLockFile<T>(file: string, fn: () => Promise<T>, now = Date.now): Promise<T> {
  const lock = lockPathOf(file);
  await take(lock, file, now);
  // Kept fresh while held, so a long save (a large file on a slow share) never looks left behind.
  const beat = setInterval(() => {
    const t = new Date(now());
    utimes(lock, t, t).catch((e: unknown) => console.warn(`Couldn’t keep the lock on ${file} fresh:`, e));
  }, LOCK_STALE_MS / 4);
  try {
    return await fn();
  } finally {
    clearInterval(beat);
    await rm(lock, { force: true });
  }
}

async function take(lock: string, file: string, now: () => number): Promise<void> {
  const started = now();
  for (let wait = 5; ; wait = Math.min(wait * 2, 100)) {
    const handle = await open(lock, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o644).catch(
      (e: unknown) => {
        if (!isCode(e, 'EEXIST')) throw e;
        return null;
      },
    );
    if (handle) {
      try {
        await handle.writeFile(`${process.pid}\n`);
        await handle.close();
        return;
      } catch (e) {
        // Not a lock anyone holds: left, it would block every save for 10 s.
        await handle
          .close()
          .catch((closeError: unknown) => console.warn('Couldn’t close a lock file:', closeError));
        await rm(lock, { force: true });
        throw e;
      }
    }
    const held = await stat(lock).catch(() => null);
    if (held && now() - held.mtimeMs > LOCK_STALE_MS) {
      await removeStale(lock, held.ino, held.mtimeMs);
      continue;
    }
    if (now() - started > LOCK_WAIT_MS)
      throw new FolderError('busy', `“${path.basename(file)}” is being saved by another program.`);
    await sleep(wait);
  }
}

/**
 * Removes the stale lock that was seen, but never a fresh one another save made after taking it over: the lock
 * is moved aside (only one mover can win), and put back if it isn't the one that was seen.
 */
async function removeStale(lock: string, ino: number, mtimeMs: number): Promise<void> {
  // A temp file's name, so a crash here leaves nothing that lists or blocks.
  const aside = `${lock}.${randomBytes(6).toString('hex')}.tmp`;
  if (
    !(await rename(lock, aside).then(
      () => true,
      () => false,
    ))
  )
    return;
  const moved = await stat(aside).catch(() => null);
  if (moved && (moved.ino !== ino || moved.mtimeMs !== mtimeMs))
    await link(aside, lock).catch((e: unknown) =>
      console.warn('Couldn’t put back a lock taken in error:', e),
    );
  await rm(aside, { force: true });
}
