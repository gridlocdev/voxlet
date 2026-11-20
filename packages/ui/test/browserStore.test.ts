import { describe, expect, it } from 'vitest';
import { BrowserStore } from '../src/index.ts';
import { fakeFolder } from './fakeFileSystem.ts';

describe('BrowserStore', () => {
  it('leaves no empty file behind when writing a new file fails', async () => {
    const { root, fs } = fakeFolder('Memos');
    const store = new BrowserStore(root as unknown as FileSystemDirectoryHandle);
    fs.failWrites.add('a.webm');
    await expect(store.write('a.webm', new Uint8Array([1]), { create: true })).rejects.toThrow('disk full');
    expect(await store.list('')).toEqual([]);
    fs.failWrites.clear();
    await expect(store.write('a.webm', new Uint8Array([1]), { create: true })).resolves.toBeTruthy();
  });

  it('lists the rest when a file goes while the folder is being read', async () => {
    const { root, fs } = fakeFolder('Memos');
    const store = new BrowserStore(root as unknown as FileSystemDirectoryHandle);
    await store.write('a.webm', new Uint8Array([1]), { create: true });
    await store.write('b.webm', new Uint8Array([2]), { create: true });
    fs.gone.add('a.webm');
    expect((await store.list('')).map((e) => e.name)).toEqual(['b.webm']);
  });

  it('moves a file by renaming it, so it is never in two places (PRD §3.3)', async () => {
    const { root, fs } = fakeFolder('Memos');
    const store = new BrowserStore(root as unknown as FileSystemDirectoryHandle);
    await store.write('a.webm', new Uint8Array([1, 2]), { create: true });
    // The old file can't be removed: copying it first would leave it twice.
    fs.failRemoves.add('a.webm');
    await store.move('a.webm', 'Work/a.webm');
    expect((await store.list('')).map((e) => e.name)).toEqual(['Work']);
    expect((await store.read('Work/a.webm')).bytes).toEqual(new Uint8Array([1, 2]));
  });

  it('copies, then removes, where file handles can’t rename themselves', async () => {
    const { root, fs } = fakeFolder('Memos');
    fs.noMove = true;
    const store = new BrowserStore(root as unknown as FileSystemDirectoryHandle);
    await store.write('a.webm', new Uint8Array([1, 2]), { create: true });
    await store.write('b.webm', new Uint8Array([3]), { create: true });
    await expect(store.move('a.webm', 'b.webm')).rejects.toThrow('already exists');
    await store.move('a.webm', 'c.webm');
    expect((await store.list('')).map((e) => e.name).sort()).toEqual(['b.webm', 'c.webm']);
  });
});
