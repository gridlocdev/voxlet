import { describe, expect, it, vi } from 'vitest';
import { Library, MemoryStore, decodeText, type Recording } from '../src/index.ts';

const recording = (at: string, bytes = [1, 2, 3]): Recording => ({
  bytes: Uint8Array.from(bytes),
  mime: 'audio/webm;codecs=opus',
  startedAt: new Date(at),
  durationMs: 4200,
  peaks: 'AAEC',
});

describe('Library (PRD §3)', () => {
  it('saves a recording as audio plus metadata and lists it', async () => {
    const store = new MemoryStore();
    const library = new Library(store);
    await library.refresh();
    expect(library.memos.value).toEqual([]);
    const key = await library.save(recording('2026-11-19T14:32:01Z'), { timeZone: 'UTC', random: 1 });
    expect(key).toBe('m_20261119T143201Z_000001');
    expect(store.paths()).toEqual([
      '2026-11-19 1432 New Recording.json',
      '2026-11-19 1432 New Recording.webm',
    ]);
    const meta = JSON.parse(store.text('2026-11-19 1432 New Recording.json')!) as Record<string, unknown>;
    expect(meta).toMatchObject({ voxlet: 1, title: 'New Recording', durationMs: 4200, peaks: 'AAEC' });
    expect(library.memos.value.map((m) => [m.key, m.title, m.status])).toEqual([
      [key, 'New Recording', 'ok'],
    ]);
    expect([...(await library.audio(library.find(key)!))]).toEqual([1, 2, 3]);
  });

  it('counts a memo as saved once its audio is written, even if the details file or re-reading fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const store = new MemoryStore();
    store.failWrites.add('2026-11-19 1432 New Recording.json');
    const library = new Library(store);
    const key = await library.save(recording('2026-11-19T14:32:01Z'), { timeZone: 'UTC' });
    expect(key).toBe('2026-11-19 1432 New Recording.webm');
    expect(library.memos.value.map((m) => [m.key, m.title, m.status])).toEqual([
      [key, 'New Recording', 'no-metadata'],
    ]);

    const other = new MemoryStore();
    const list = other.list.bind(other);
    let calls = 0;
    vi.spyOn(other, 'list').mockImplementation((dir) =>
      ++calls > 1 ? Promise.reject(new Error('offline')) : list(dir),
    );
    await expect(
      new Library(other).save(recording('2026-11-19T14:40:00Z'), { timeZone: 'UTC' }),
    ).resolves.toMatch(/^m_/);
    vi.restoreAllMocks();
  });

  it('numbers titles and file names, newest first', async () => {
    const library = new Library(new MemoryStore());
    await library.save(recording('2026-11-19T14:32:01Z'), { timeZone: 'UTC' });
    await library.save(recording('2026-11-19T14:32:40Z'), { timeZone: 'UTC' });
    expect(library.memos.value.map((m) => [m.title, m.audioPath])).toEqual([
      ['New Recording 2', '2026-11-19 1432 New Recording 2.webm'],
      ['New Recording', '2026-11-19 1432 New Recording.webm'],
    ]);
  });

  it('never overwrites a file that appears under the new name', async () => {
    const store = new MemoryStore('Memos', { '2026-11-19 1432 New Recording.webm': 'someone else’s' });
    const library = new Library(store);
    await library.save(recording('2026-11-19T14:32:01Z'), { timeZone: 'UTC' });
    expect(store.text('2026-11-19 1432 New Recording.webm')).toBe('someone else’s');
    expect(store.paths()).toContain('2026-11-19 1432 New Recording 2.webm');
  });

  it('sees two changes to a file within the second its disk keeps modified times in', async () => {
    const store = new MemoryStore();
    const library = new Library(store);
    const key = await library.save(recording('2026-11-19T14:32:01Z'), { timeZone: 'UTC' });
    const list = store.list.bind(store);
    const second = Math.floor(Date.now() / 1000) * 1000;
    vi.spyOn(store, 'list').mockImplementation(async (dir) =>
      (await list(dir)).map((e) => ({ ...e, modified: second })),
    );
    await library.refresh();
    const path = '2026-11-19 1432 New Recording.json';
    const text = store.text(path)!.replace('New Recording"', 'Renamed"');
    await store.write(path, new TextEncoder().encode(text));
    await library.refresh();
    expect(library.find(key)?.title).toBe('Renamed');
    vi.restoreAllMocks();
  });

  it('reads subfolders one level down and picks up changes made elsewhere', async () => {
    const store = new MemoryStore();
    const library = new Library(store);
    await library.save(recording('2026-11-19T14:32:01Z'), { timeZone: 'UTC', folder: 'Work' });
    expect(library.folders.value).toEqual(['Work']);
    expect(library.memos.value[0]!.folder).toBe('Work');
    const path = 'Work/2026-11-19 1432 New Recording.json';
    store.touch(path, decodeText((await store.read(path)).bytes).replace('"New Recording"', '"Renamed"'));
    await library.refresh();
    expect(library.memos.value[0]!.title).toBe('Renamed');
  });
});
