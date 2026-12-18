import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readTextFile, syncFolder, versionOf, writeAtomic } from '../src/index.ts';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'voxlet-files-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('atomic files', () => {
  it('writes, reads back and versions the text', async () => {
    const file = path.join(dir, 'sub', 'memo.json');
    await writeAtomic(file, '{"voxlet":1}\n');
    const read = await readTextFile(file);
    expect(read.text).toBe('{"voxlet":1}\n');
    expect(read.version).toBe(versionOf(read.text!));
    expect(await readdir(path.dirname(file))).toEqual(['memo.json']);
  });

  it('never fails a change because the folder flush after it failed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    // The folder is gone by the time it is flushed (ENOENT): logged, not thrown.
    await expect(syncFolder(path.join(dir, 'gone'))).resolves.toBeUndefined();
    // Windows can't open a folder to flush it, so there it returns before trying and has nothing to log.
    expect(warn).toHaveBeenCalledTimes(process.platform === 'win32' ? 0 : 1);
    warn.mockRestore();
  });

  it('makes a new file only if nothing has its name, whatever made it', async () => {
    const file = path.join(dir, 'a.json');
    await writeAtomic(file, 'mine', { exclusive: true });
    expect(await readFile(file, 'utf8')).toBe('mine');
    // Another program (a sync client, say) put a file there after Voxlet looked.
    await writeFile(path.join(dir, 'b.json'), 'theirs');
    await expect(writeAtomic(path.join(dir, 'b.json'), 'mine', { exclusive: true })).rejects.toMatchObject({
      code: 'EEXIST',
    });
    expect(await readFile(path.join(dir, 'b.json'), 'utf8')).toBe('theirs');
    expect((await readdir(dir)).sort()).toEqual(['a.json', 'b.json']);
  });

  it('reads a missing file as nulls', async () => {
    expect(await readTextFile(path.join(dir, 'none.json'))).toEqual({ text: null, version: null });
  });

  it('replaces a symlink target and keeps the link', async () => {
    const real = path.join(dir, 'real.json');
    const link = path.join(dir, 'link.json');
    await writeFile(real, 'old');
    await symlink(real, link);
    await writeAtomic(link, 'new');
    expect(await readFile(real, 'utf8')).toBe('new');
    expect((await readTextFile(link)).text).toBe('new');
  });
});
