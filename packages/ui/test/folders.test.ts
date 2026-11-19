import { describe, expect, it, vi } from 'vitest';
import { writeMetadata } from '@voxlet/core';
import { Library, MemoChanged, MemoryStore, type Recording } from '../src/index.ts';

const NOW = new Date('2026-11-19T15:00:00Z');

const recording = (at: string): Recording => ({
  bytes: Uint8Array.from([1, 2, 3]),
  mime: 'audio/mp4',
  startedAt: new Date(at),
  durationMs: 4200,
  peaks: '',
});

async function setUp() {
  const store = new MemoryStore();
  const library = new Library(store);
  const key = await library.save(recording('2026-11-19T14:32:01Z'), { timeZone: 'UTC', random: 1 });
  return { store, library, key, memo: () => library.find(key)! };
}

describe('folders (PRD §11)', () => {
  it('makes New Folder, numbered when taken', async () => {
    const { store, library } = await setUp();
    expect(await library.makeFolder()).toBe('New Folder');
    expect(await library.makeFolder('new folder')).toBe('new folder 2');
    expect(await library.makeFolder('  .Work  ')).toBe('Work');
    expect(library.folders.value).toEqual(['New Folder', 'new folder 2', 'Work']);
    expect((await store.list('')).filter((e) => e.kind === 'dir').map((e) => e.name)).toHaveLength(3);
  });

  it('moves a memo’s files into a folder and back, keeping its name or adding a number', async () => {
    const { store, library, memo, key } = await setUp();
    await library.makeFolder('Work');
    await library.move(memo(), 'Work', { now: NOW });
    expect(store.paths()).toEqual([
      'Work/2026-11-19 1432 New Recording.json',
      'Work/2026-11-19 1432 New Recording.m4a',
    ]);
    expect(memo()).toMatchObject({ key, folder: 'Work', status: 'ok' });
    expect(memo().meta!.modified).toBe(NOW.toISOString());
    await library.save(recording('2026-11-19T14:32:20Z'), {
      timeZone: 'UTC',
      random: 2,
      title: 'New Recording',
    });
    await library.move(memo(), '', { now: NOW });
    expect(memo().audioPath).toBe('2026-11-19 1432 New Recording 2.m4a');
  });

  it('puts the files back when a step fails, and refuses a memo changed elsewhere (§10)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { store, library, memo } = await setUp();
    const before = store.paths();
    store.failWrites.add('Work/2026-11-19 1432 New Recording.json');
    await expect(library.move(memo(), 'Work', { now: NOW })).rejects.toThrow('disk is full');
    expect(store.paths()).toEqual(before);
    store.failWrites.clear();
    store.touch(memo().metaPath!, writeMetadata({ ...memo().meta!, title: 'Theirs' }));
    await expect(library.move(memo(), 'Work', { now: NOW })).rejects.toBeInstanceOf(MemoChanged);
    await library.move(memo(), 'Work', { now: NOW, force: true });
    expect(memo().folder).toBe('Work');
    vi.restoreAllMocks();
  });

  it('renames a folder by moving its files, refusing a taken name, and changes case alone', async () => {
    const { store, library, memo, key } = await setUp();
    await library.makeFolder('Work');
    await library.makeFolder('Home');
    await library.move(memo(), 'Work', { now: NOW });
    await expect(library.renameFolder('Work', 'home')).rejects.toThrow(
      'A folder named “home” already exists.',
    );
    expect(await library.renameFolder('Work', 'Projects')).toBe('Projects');
    expect(library.folders.value).toEqual(['Home', 'Projects']);
    expect(library.find(key)!.folder).toBe('Projects');
    expect(await library.renameFolder('Projects', 'projects')).toBe('projects');
    expect(library.folders.value).toEqual(['Home', 'projects']);
    expect(store.paths()).toEqual([
      'projects/2026-11-19 1432 New Recording.json',
      'projects/2026-11-19 1432 New Recording.m4a',
    ]);
    expect(await library.renameFolder('projects', '  ')).toBe('projects');
  });

  it('deletes a folder: its memos to the trash, then the folder; Undo brings both back', async () => {
    const { store, library, memo, key } = await setUp();
    await library.makeFolder('Work');
    await library.move(memo(), 'Work', { now: NOW });
    const { items, removed } = await library.deleteFolder('Work', NOW);
    expect(removed).toBe(true);
    expect(items).toHaveLength(1);
    expect(library.folders.value).toEqual([]);
    expect(library.memos.value).toEqual([]);
    await library.restoreFolder('Work', items);
    expect(library.folders.value).toEqual(['Work']);
    expect(library.find(key)!.folder).toBe('Work');
    expect(store.paths()).toContain('Work/2026-11-19 1432 New Recording.m4a');
  });

  it('keeps a folder that has other files in it', async () => {
    const store = new MemoryStore('Memos', { 'Work/notes.txt': 'hi', 'Work/.DS_Store': '' });
    const library = new Library(store);
    await library.refresh();
    expect((await library.deleteFolder('Work', NOW)).removed).toBe(false);
    expect(store.paths()).toEqual(['Work/.DS_Store', 'Work/notes.txt']);
    const litter = new MemoryStore('Memos', { 'Old/.DS_Store': '' });
    const other = new Library(litter);
    await other.refresh();
    expect((await other.deleteFolder('Old', NOW)).removed).toBe(true);
    expect(litter.paths()).toEqual([]);
  });
});
