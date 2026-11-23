import {
  lstat,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FolderError,
  FolderStore,
  LOCK_STALE_MS,
  folderResult,
  lockPathOf,
  versionOf,
  withLockFile,
} from '../src/index.ts';

let dir: string;
let store: FolderStore;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'voxlet-folder-'));
  store = new FolderStore(dir);
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const bytes = (text: string) => new TextEncoder().encode(text);
const code = (p: Promise<unknown>) =>
  p.then(
    () => 'no error',
    (e: unknown) => (e instanceof FolderError ? e.code : String(e)),
  );

describe('the folder store', () => {
  it('refuses to list, save into or make again a memo folder that is gone', async () => {
    const gone = new FolderStore(path.join(dir, 'Unplugged'));
    expect(await code(gone.list(''))).toBe('missing');
    expect(await code(gone.write('a.webm', bytes('x'), { create: true }))).toBe('missing');
    expect(await code(gone.move('a.webm', 'b.webm'))).toBe('missing');
    expect(await lstat(path.join(dir, 'Unplugged')).catch(() => null)).toBeNull();
    expect(await store.list('No Such Subfolder')).toEqual([]);
  });

  it('refuses paths that leave the folder', async () => {
    for (const p of ['../x.json', 'a/../../x.json', '/etc/passwd', 'a\\..\\x.json', './x.json'])
      expect(await code(store.read(p)), p).toBe('outside');
    expect(await code(store.write('../x.json', bytes('x')))).toBe('outside');
  });

  it('lists neither its temp files nor its lock files', async () => {
    await store.write('Home.webm', bytes('h'));
    await writeFile(path.join(dir, '.Home.webm.0123456789ab.tmp'), 'partial');
    await writeFile(lockPathOf(path.join(dir, 'Home.webm')), '1');
    expect((await store.list('')).map((e) => e.name)).toEqual(['Home.webm']);
  });

  it('deletes temp files a crash left an hour ago, and keeps a save’s own', async () => {
    const old = path.join(dir, '.memo.webm.0123456789ab.tmp');
    const fresh = path.join(dir, '.memo.json.ba9876543210.tmp');
    await writeFile(old, 'half a recording');
    await writeFile(fresh, 'being written');
    const hourAgo = new Date(Date.now() - 61 * 60 * 1000);
    await utimes(old, hourAgo, hourAgo);
    expect(await store.list('')).toEqual([]);
    expect(await lstat(old).catch(() => null)).toBeNull();
    expect(await lstat(fresh).catch(() => null)).not.toBeNull();
  });

  it('saves through a symlink to its target and keeps the link', async () => {
    const real = path.join(dir, 'real.json');
    await writeFile(real, 'one');
    await symlink(real, path.join(dir, 'Link.json'));
    const { version } = await store.read('Link.json');
    await store.write('Link.json', bytes('two'), { expected: version });
    expect((await lstat(path.join(dir, 'Link.json'))).isSymbolicLink()).toBe(true);
    expect(await readlink(path.join(dir, 'Link.json'))).toBe(real);
    expect(await readFile(real, 'utf8')).toBe('two');
  });

  it('lets one of two racing conditional saves through, and the other sees the change', async () => {
    const other = new FolderStore(dir);
    const base = await store.write('a.json', bytes('base'));
    const results = await Promise.all([
      code(store.write('a.json', bytes('mine'), { expected: base })),
      code(other.write('a.json', bytes('theirs'), { expected: base })),
    ]);
    expect(results.sort()).toEqual(['changed', 'no error']);
    const text = await readFile(path.join(dir, 'a.json'), 'utf8');
    expect(['mine', 'theirs']).toContain(text);
    await expect(lstat(lockPathOf(path.join(dir, 'a.json')))).rejects.toThrow();
  });

  it('versions files by the SHA-256 of their bytes', async () => {
    const version = await store.write('a.json', bytes('é'));
    expect(version).toBe(versionOf(bytes('é')));
    expect(version).toBe(versionOf('é'));
  });

  it('answers with plain data that crosses IPC', async () => {
    expect(await folderResult(() => store.read('none.json'))).toMatchObject({ ok: false, code: 'not-found' });
    expect(await folderResult(() => Promise.reject(new Error('disk full')))).toEqual({
      ok: false,
      code: 'failed',
      message: 'disk full',
    });
  });
});

describe('lock files', () => {
  it('takes over a lock left by a process that died', async () => {
    const file = path.join(dir, 'a.json');
    const lock = lockPathOf(file);
    await writeFile(lock, '99999');
    const old = new Date(Date.now() - 11_000);
    await utimes(lock, old, old);
    expect(await withLockFile(file, () => Promise.resolve('ran'))).toBe('ran');
    await expect(lstat(lock)).rejects.toThrow();
  });

  it('lets only one of two saves take over a stale lock', async () => {
    const file = path.join(dir, 'a.json');
    const lock = lockPathOf(file);
    await writeFile(lock, '99999');
    const old = new Date(Date.now() - 11_000);
    await utimes(lock, old, old);
    let inside = 0;
    let most = 0;
    const save = () =>
      withLockFile(file, async () => {
        most = Math.max(most, ++inside);
        await new Promise((r) => setTimeout(r, 30));
        inside--;
      });
    await Promise.all([save(), save(), save()]);
    expect(most).toBe(1);
    expect((await readdir(dir)).filter((n) => n !== 'a.json')).toEqual([]);
  });

  it('never lets two saves in at once while several take over a stale lock, round after round', async () => {
    const file = path.join(dir, 'a.json');
    const lock = lockPathOf(file);
    let inside = 0;
    let most = 0;
    const save = () =>
      withLockFile(file, async () => {
        most = Math.max(most, ++inside);
        await new Promise((r) => setImmediate(r));
        inside--;
      });
    for (let round = 0; round < 12; round++) {
      await writeFile(lock, '99999');
      const old = new Date(Date.now() - 11_000);
      await utimes(lock, old, old);
      await Promise.all([save(), save(), save(), save(), save()]);
    }
    expect(most).toBe(1);
    expect((await readdir(dir)).filter((n) => n !== 'a.json')).toEqual([]);
  });

  it('keeps its lock fresh while a long save runs', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const file = path.join(dir, 'a.json');
    let clock = Date.now();
    let finish!: () => void;
    const holding = withLockFile(
      file,
      () => new Promise<void>((r) => (finish = r)),
      () => clock,
    );
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    clock += 30_000;
    vi.advanceTimersByTime(LOCK_STALE_MS / 2);
    await vi.waitFor(async () =>
      expect((await stat(lockPathOf(file))).mtimeMs).toBeGreaterThan(clock - 2000),
    );
    finish();
    await holding;
    vi.useRealTimers();
  });

  it('waits for a lock that another save keeps fresh, then gives up', async () => {
    const file = path.join(dir, 'a.json');
    const lock = lockPathOf(file);
    await writeFile(lock, '1');
    // Touched a minute ahead, so it never looks left behind while the clock runs on.
    const later = new Date(Date.now() + 60_000);
    await utimes(lock, later, later);
    let clock = Date.now();
    const now = () => (clock += 1000);
    await expect(withLockFile(file, () => Promise.resolve('ran'), now)).rejects.toThrow(
      'is being saved by another program',
    );
  });

  it('lets the next save in when the one holding it finishes, even by failing', async () => {
    const file = path.join(dir, 'a.json');
    const order: string[] = [];
    let entered!: () => void;
    const holding = new Promise<void>((r) => (entered = r));
    const first = withLockFile(file, async () => {
      order.push('first');
      entered();
      await new Promise((r) => setTimeout(r, 30));
      throw new Error('boom');
    });
    await holding;
    const second = withLockFile(file, () => {
      order.push('second');
      return Promise.resolve();
    });
    await expect(first).rejects.toThrow('boom');
    await second;
    expect(order).toEqual(['first', 'second']);
  });
});
