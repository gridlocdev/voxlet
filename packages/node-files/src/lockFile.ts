/**
 * Lock files (PRD §3.4): `.<name>.lock` beside a file while a save checks its version and writes, so the desktop
 * app, the NAS server and the CLI never check and write one file at once. The holder touches it every few seconds,
 * so a lock older than 10 s was left by a process that died, and is taken over.
 */
import { constants } from 'node:fs';
import { open, rm, stat, utimes } from 'node:fs/promises';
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
      await removeStale(lock, held.ino, held.mtimeMs, now);
      continue;
    }
    if (now() - started > LOCK_WAIT_MS)
      throw new FolderError('busy', `“${path.basename(file)}” is being saved by another program.`);
    await sleep(wait);
  }
}

/**
 * Removes the stale lock that was seen, but never a fresh one another save made after taking it over. Takeovers
 * go one at a time behind `.<name>.takeover.lock`: under it the lock is looked at again and removed only if it is
 * still the stale one. A fresh lock can't appear meanwhile, as it's only made once the stale one is gone. Moving
 * the lock aside and back instead left a moment with no lock, in which a third save could get in.
 */
async function removeStale(lock: string, ino: number, mtimeMs: number, now: () => number): Promise<void> {
  const guard = lock.replace(/\.lock$/, '.takeover.lock');
  const handle = await open(guard, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o644).catch(
    (e: unknown) => {
      if (!isCode(e, 'EEXIST')) throw e;
      return null;
    },
  );
  if (!handle) {
    // Another save is taking it over. A guard left by one that died blocks no one for long.
    const left = await stat(guard).catch(() => null);
    if (left && now() - left.mtimeMs > LOCK_STALE_MS) await rm(guard, { force: true });
    return;
  }
  try {
    await handle.close();
    const still = await stat(lock).catch(() => null);
    if (still && still.ino === ino && still.mtimeMs === mtimeMs) await rm(lock, { force: true });
  } finally {
    await rm(guard, { force: true });
  }
}
