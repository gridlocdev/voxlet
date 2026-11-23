import { describe, expect, it, vi } from 'vitest';
import {
  FileListStore,
  Library,
  NotFoundError,
  READ_ONLY_FOLDER,
  decodeText,
  type MemoStore,
} from '../src/index.ts';

/** A file as `<input type="file" webkitdirectory>` hands it over: its path starts with the folder's name. */
function picked(path: string, text: string, modified = 1_000): File {
  const file = new File([text], path.slice(path.lastIndexOf('/') + 1), { lastModified: modified });
  Object.defineProperty(file, 'webkitRelativePath', { value: path });
  return file;
}

const meta = (title: string, audio: string) =>
  JSON.stringify({
    voxlet: 1,
    id: `m_20261117T091500Z_${title.length.toString().padStart(6, '0')}`,
    title,
    created: '2026-11-17T09:15:00Z',
    durationMs: 2000,
    audio,
    mime: 'audio/webm;codecs=opus',
    peaks: '',
    modified: '2026-11-17T09:15:00Z',
  });

const FILES = [
  picked('Memos/2026-11-17 0915 Groceries.webm', 'audio-1', 5_000),
  picked('Memos/2026-11-17 0915 Groceries.json', meta('Groceries', '2026-11-17 0915 Groceries.webm')),
  picked('Memos/Work/2026-11-16 0800 Standup.webm', 'audio-2'),
  picked('Memos/Work/2026-11-16 0800 Standup.json', meta('Standup', '2026-11-16 0800 Standup.webm')),
  picked('Memos/.DS_Store', 'junk'),
  picked('Memos/@eaDir/2026-11-17 0915 Groceries.webm/SYNOINDEX', 'junk'),
];

describe('FileListStore: a folder picked with the file input (PRD §18)', () => {
  it('takes its name from the folder and its paths from inside it, leaving out system clutter', async () => {
    const store = new FileListStore(FILES);
    expect(store.name).toBe('Memos');
    expect(store.isPrivate).toBe(false);
    expect((await store.list('')).map((e) => [e.path, e.kind])).toEqual([
      ['Work', 'dir'],
      ['2026-11-17 0915 Groceries.webm', 'file'],
      ['2026-11-17 0915 Groceries.json', 'file'],
    ]);
    expect((await store.list('Work')).map((e) => e.path)).toEqual([
      'Work/2026-11-16 0800 Standup.webm',
      'Work/2026-11-16 0800 Standup.json',
    ]);
    expect(await store.list('Missing')).toEqual([]);
    const file = (await store.list('')).find((e) => e.name === '2026-11-17 0915 Groceries.webm');
    expect(file).toMatchObject({ size: 7, modified: 5_000 });
  });

  it('reads files, and a path that isn’t there rejects', async () => {
    const store = new FileListStore(FILES);
    const data = await store.read('Work/2026-11-16 0800 Standup.webm');
    expect(decodeText(data.bytes)).toBe('audio-2');
    expect(data.version).toMatch(/^[0-9a-f]{64}$/);
    await expect(store.read('Gone.webm')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('is read-only: every write rejects with the reason, and nothing changes', async () => {
    const store: MemoStore = new FileListStore(FILES);
    expect(store.readOnly).toBe(READ_ONLY_FOLDER);
    const bytes = new Uint8Array([1]);
    await expect(store.write('New.webm', bytes)).rejects.toThrow(READ_ONLY_FOLDER);
    await expect(store.move('2026-11-17 0915 Groceries.webm', 'Other.webm')).rejects.toThrow(
      READ_ONLY_FOLDER,
    );
    await expect(store.remove('2026-11-17 0915 Groceries.webm')).rejects.toThrow(READ_ONLY_FOLDER);
    await expect(store.makeDir('New')).rejects.toThrow(READ_ONLY_FOLDER);
    await expect(store.removeDir('Work')).rejects.toThrow(READ_ONLY_FOLDER);
    expect(await store.list('')).toHaveLength(3);
  });

  it('lists its memos in a Library without trying to write', async () => {
    const store = new FileListStore(FILES);
    const write = vi.spyOn(store, 'write');
    const move = vi.spyOn(store, 'move');
    const library = new Library(store);
    await library.refresh();
    expect(library.memos.value.map((m) => [m.title, m.folder])).toEqual([
      ['Groceries', ''],
      ['Standup', 'Work'],
    ]);
    expect(write).not.toHaveBeenCalled();
    expect(move).not.toHaveBeenCalled();
  });
});
