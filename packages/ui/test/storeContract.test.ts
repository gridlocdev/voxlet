// One contract for every MemoStore: the folder session relies on these answers whatever the folder is
// backed by.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { FolderStore, folderResult } from '@voxlet/node-files';
import {
  BrowserStore,
  ConflictError,
  MemoryStore,
  NativeStore,
  NotFoundError,
  decodeText,
  encodeText,
  versionOf,
  type MemoStore,
  type NativeFiles,
} from '../src/index.ts';
import { fakeFolder } from './fakeFileSystem.ts';

const temp = mkdtempSync(path.join(tmpdir(), 'voxlet-contract-'));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
let folders = 0;

/** The desktop app's store: the page's NativeStore over a FolderStore, joined as its bridge does. The app's own folder store is in
 * Rust and has the same contract in its tests (folder_store.rs). */
function nativeStore(): MemoStore {
  const root = path.join(temp, `folder ${++folders}`);
  mkdirSync(root);
  const disk = new FolderStore(root);
  const files: NativeFiles = {
    list: (dir) => folderResult(() => disk.list(dir)),
    read: (p) => folderResult(() => disk.read(p)),
    write: (p, bytes, opts) => folderResult(() => disk.write(p, bytes, opts)),
    move: (from, to) => folderResult(() => disk.move(from, to)),
    remove: (p) => folderResult(() => disk.remove(p)),
    makeDir: (p) => folderResult(() => disk.makeDir(p)),
    removeDir: (p) => folderResult(() => disk.removeDir(p)),
  };
  return new NativeStore(files, 'Memos', disk.root);
}

const stores: [string, () => MemoStore][] = [
  ['NativeStore over FolderStore', nativeStore],
  ['MemoryStore', () => new MemoryStore('Memos')],
  ['BrowserStore', () => new BrowserStore(fakeFolder('Memos').root as unknown as FileSystemDirectoryHandle)],
];

describe.each(stores)('%s keeps the store contract', (_name, make) => {
  let store: MemoStore;
  beforeEach(() => {
    store = make();
  });

  const text = async (p: string) => decodeText((await store.read(p)).bytes);
  const reason = (p: Promise<unknown>) =>
    p.then(
      () => 'no error',
      (e: unknown) => (e instanceof ConflictError ? e.reason : String(e)),
    );

  it('reads back what it wrote, with the SHA-256 of the bytes as the version', async () => {
    const version = await store.write('Work.json', encodeText('hello'));
    const read = await store.read('Work.json');
    expect(decodeText(read.bytes)).toBe('hello');
    expect(read.version).toBe(version);
    expect(version).toBe(await versionOf(encodeText('hello')));
    expect(version).toMatch(/^[0-9a-f]{64}$/);
  });

  it('makes parent folders, and lists files and folders with folder paths', async () => {
    await store.write('.voxlet/trash.json', encodeText('t'));
    await store.write('Home.json', encodeText('h'));
    const root = (await store.list('')).map((e) => [e.path, e.kind]).sort();
    expect(root).toEqual([
      ['.voxlet', 'dir'],
      ['Home.json', 'file'],
    ]);
    expect((await store.list('.voxlet')).map((e) => [e.path, e.name, e.size])).toEqual([
      ['.voxlet/trash.json', 'trash.json', 1],
    ]);
    expect(await store.list('missing')).toEqual([]);
  });

  it('refuses a save over a version it did not read', async () => {
    const first = await store.write('a.json', encodeText('one'));
    await store.write('a.json', encodeText('two, from elsewhere'));
    expect(await reason(store.write('a.json', encodeText('mine'), { expected: first }))).toBe('changed');
    expect(await text('a.json')).toBe('two, from elsewhere');
  });

  it('saves over the version it read', async () => {
    const first = await store.write('a.json', encodeText('one'));
    const second = await store.write('a.json', encodeText('two'), { expected: first });
    expect(await text('a.json')).toBe('two');
    expect(second).not.toBe(first);
  });

  it('does not bring back a file deleted since it was read', async () => {
    const version = await store.write('a.json', encodeText('one'));
    await store.remove('a.json');
    expect(await reason(store.write('a.json', encodeText('mine'), { expected: version }))).toBe('deleted');
    await expect(store.read('a.json')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('does not make the folders of a file deleted since it was read', async () => {
    const version = await store.write('.voxlet/trash.json', encodeText('one'));
    await store.remove('.voxlet/trash.json');
    expect(await reason(store.write('.voxlet/trash.json', encodeText('mine'), { expected: version }))).toBe(
      'deleted',
    );
  });

  it('refuses to create over an existing file, and an unconditional save overwrites', async () => {
    await store.write('a.json', encodeText('one'));
    expect(await reason(store.write('a.json', encodeText('new'), { create: true }))).toBe('exists');
    await store.write('a.json', encodeText('forced'));
    expect(await text('a.json')).toBe('forced');
  });

  it('throws NotFoundError for a missing file', async () => {
    await expect(store.read('nope.json')).rejects.toBeInstanceOf(NotFoundError);
    await expect(store.remove('nope.json')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('moves a file, into a folder too, and refuses a taken name', async () => {
    await store.write('a.json', encodeText('a'));
    await store.write('b.json', encodeText('b'));
    await store.move('a.json', '.voxlet/trash/a.json');
    expect(await text('.voxlet/trash/a.json')).toBe('a');
    await expect(store.read('a.json')).rejects.toBeInstanceOf(NotFoundError);
    expect(await reason(store.move('b.json', '.voxlet/trash/a.json'))).toBe('exists');
    expect(await text('b.json')).toBe('b');
  });

  it('makes an empty folder, refuses a taken name, and removes it only when empty (§11)', async () => {
    await store.makeDir('Work');
    expect((await store.list('')).map((e) => [e.name, e.kind])).toEqual([['Work', 'dir']]);
    expect(await reason(store.makeDir('Work'))).toBe('exists');
    await store.write('Work/a.json', encodeText('a'));
    await expect(store.removeDir('Work')).rejects.toThrow('“Work” isn’t empty.');
    await store.remove('Work/a.json');
    await store.removeDir('Work');
    expect(await store.list('')).toEqual([]);
    await expect(store.removeDir('Work')).rejects.toBeInstanceOf(NotFoundError);
  });
});
