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
});
