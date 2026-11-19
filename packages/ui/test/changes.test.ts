import { describe, expect, it, vi } from 'vitest';
import { TRASH_DIR, writeMetadata } from '@voxlet/core';
import { webmFixture } from './webmFixture.ts';
import { Library, MemoChanged, MemoryStore, differences, type Recording } from '../src/index.ts';

const NOW = new Date('2026-11-19T15:00:00Z');
const OPTS = { now: NOW, timeZone: 'UTC' };

const recording = (at: string): Recording => ({
  bytes: Uint8Array.from([1, 2, 3]),
  mime: 'audio/mp4',
  startedAt: new Date(at),
  durationMs: 4200,
  peaks: '',
});

async function oneMemo() {
  const store = new MemoryStore();
  const library = new Library(store);
  const key = await library.save(recording('2026-11-19T14:32:01Z'), { timeZone: 'UTC', random: 1 });
  return { store, library, key, memo: () => library.find(key)! };
}

describe('rename (PRD §8.2)', () => {
  it('renames the audio and metadata together, keeping the date and time', async () => {
    const { store, library, memo } = await oneMemo();
    await library.rename(memo(), 'Kitchen idea', OPTS);
    expect(store.paths()).toEqual(['2026-11-19 1432 Kitchen idea.json', '2026-11-19 1432 Kitchen idea.m4a']);
    expect(memo()).toMatchObject({
      title: 'Kitchen idea',
      status: 'ok',
      audioPath: '2026-11-19 1432 Kitchen idea.m4a',
    });
    expect(memo().meta!.modified).toBe(NOW.toISOString());
  });

  it('only changes the title when the new one differs in case', async () => {
    const { store, library, memo } = await oneMemo();
    await library.rename(memo(), 'new recording', OPTS);
    expect(store.paths()).toEqual([
      '2026-11-19 1432 New Recording.json',
      '2026-11-19 1432 New Recording.m4a',
    ]);
    expect(memo().title).toBe('new recording');
  });

  it('takes the next free name, and leaves an empty title alone', async () => {
    const { store, library, memo } = await oneMemo();
    await library.save(recording('2026-11-19T14:32:30Z'), { timeZone: 'UTC', title: 'Idea' });
    await library.rename(memo(), 'Idea', OPTS);
    expect(store.paths()).toContain('2026-11-19 1432 Idea 2.m4a');
    await library.rename(memo(), '   ', OPTS);
    expect(memo().title).toBe('Idea');
  });

  it('puts every file back when a step fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { store, library, memo } = await oneMemo();
    store.failWrites.add('2026-11-19 1432 Kitchen idea.json');
    await expect(library.rename(memo(), 'Kitchen idea', OPTS)).rejects.toThrow('disk is full');
    expect(store.paths()).toEqual([
      '2026-11-19 1432 New Recording.json',
      '2026-11-19 1432 New Recording.m4a',
    ]);
    vi.restoreAllMocks();
  });

  it('refuses when the memo changed somewhere else, and says what changed (§10)', async () => {
    const { store, library, memo } = await oneMemo();
    const path = memo().metaPath!;
    const theirs = { ...memo().meta!, title: 'Their title' };
    store.touch(path, writeMetadata(theirs));
    const error = await library.rename(memo(), 'Mine', OPTS).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MemoChanged);
    expect(differences(memo().meta!, (error as MemoChanged).theirs)).toEqual(['title']);
    expect(store.paths()).toContain('2026-11-19 1432 New Recording.m4a');
    // Keep Mine.
    await library.rename(memo(), 'Mine', { ...OPTS, force: true });
    expect(memo().title).toBe('Mine');
  });

  it('mends a rename a crash cut short', async () => {
    const { store, memo } = await oneMemo();
    const meta = store.text(memo().metaPath!)!;
    const crashed = new MemoryStore('Memos', {
      '2026-11-19 1432 Kitchen idea.m4a': 'abc',
      '2026-11-19 1432 New Recording.json': meta,
    });
    const library = new Library(crashed);
    await library.refresh();
    expect(crashed.paths()).toEqual([
      '2026-11-19 1432 Kitchen idea.json',
      '2026-11-19 1432 Kitchen idea.m4a',
    ]);
    expect(library.memos.value.map((m) => m.status)).toEqual(['ok']);
  });
});

describe('trash (PRD §9)', () => {
  it('moves a memo’s files to the trash and back', async () => {
    const { store, library, memo, key } = await oneMemo();
    const item = await library.trash(memo(), NOW);
    expect(library.memos.value).toEqual([]);
    expect(store.paths().every((p) => p.startsWith(`${TRASH_DIR}/`))).toBe(true);
    const [listed] = await library.trashed(NOW);
    expect(listed).toMatchObject({ title: 'New Recording', folder: '', deletedAt: NOW.toISOString() });
    expect(listed!.paths).toEqual(item.paths);
    expect(await library.recover(listed!)).toBe(key);
    expect(store.paths()).toEqual([
      '2026-11-19 1432 New Recording.json',
      '2026-11-19 1432 New Recording.m4a',
    ]);
    expect(await library.trashed(NOW)).toEqual([]);
  });

  it('recovers under the next free name when the old one is taken again', async () => {
    const { store, library, memo } = await oneMemo();
    const item = await library.trash(memo(), NOW);
    await library.save(recording('2026-11-19T14:32:01Z'), { timeZone: 'UTC', random: 2 });
    const key = await library.recover(item);
    expect(store.paths()).toContain('2026-11-19 1432 New Recording (2).m4a');
    expect(library.find(key)).toMatchObject({
      status: 'ok',
      audioPath: '2026-11-19 1432 New Recording (2).m4a',
    });
  });

  it('keeps two trashed memos with the same name apart', async () => {
    const { library, memo } = await oneMemo();
    const first = await library.trash(memo(), NOW);
    const again = await library.save(recording('2026-11-19T14:32:01Z'), { timeZone: 'UTC', random: 3 });
    const second = await library.trash(library.find(again)!, new Date(NOW.getTime() + 1000));
    expect([first.trashBase, second.trashBase]).toEqual([
      '2026-11-19 1432 New Recording',
      '2026-11-19 1432 New Recording (2)',
    ]);
    expect((await library.trashed(NOW)).map((i) => i.trashBase)).toEqual([second.trashBase, first.trashBase]);
  });

  it('deletes for good, and empties trash older than 30 days', async () => {
    const { store, library, memo } = await oneMemo();
    const item = await library.trash(memo(), new Date('2026-10-01T00:00:00Z'));
    expect(await library.purgeTrash(new Date('2026-10-20T00:00:00Z'))).toBe(0);
    expect(await library.purgeTrash(NOW)).toBe(1);
    expect(store.paths()).toEqual([]);
    await expect(library.deleteForever(item)).resolves.toBeUndefined();
  });
});

describe('trim (PRD §7)', () => {
  async function webmMemo() {
    const store = new MemoryStore();
    const library = new Library(store);
    const key = await library.save(
      {
        bytes: webmFixture(500),
        mime: 'audio/webm;codecs=opus',
        startedAt: new Date('2026-11-19T14:32:01Z'),
        durationMs: 10_000,
        peaks: '',
      },
      { timeZone: 'UTC', random: 1 },
    );
    return { store, library, memo: () => library.find(key)! };
  }

  it('keeps a copy in the trash, writes the trimmed audio and its length, and Undo puts it back', async () => {
    const { store, library, memo } = await webmMemo();
    const original = store.paths().find((p) => p.endsWith('.webm'))!;
    const before = (await store.read(original)).bytes;
    const untrim = await library.trim(memo(), 1000, 3000, OPTS);
    expect(memo().durationMs).toBe(2000);
    expect(memo().meta!.durationMs).toBe(2000);
    expect(untrim.item.paths).toEqual([
      `${TRASH_DIR}/2026-11-19 1432 New Recording (before trim 2026-11-19-150000).webm`,
    ]);
    expect((await store.read(untrim.item.paths[0]!)).bytes).toEqual(before);
    expect((await library.trashed(NOW)).map((i) => i.title)).toEqual([
      'New Recording (before trim 2026-11-19-150000)',
    ]);
    await library.untrim(memo(), untrim, NOW);
    expect((await store.read(original)).bytes).toEqual(before);
    expect(memo().durationMs).toBe(10_000);
    expect(await library.trashed(NOW)).toEqual([]);
  });

  it('changes nothing when it can’t trim', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { store, library, memo } = await webmMemo();
    const before = store.paths();
    await expect(library.trim(memo(), 1000, 1200, OPTS)).rejects.toThrow('half a second');
    store.failWrites.add(memo().metaPath!);
    await expect(library.trim(memo(), 1000, 3000, OPTS)).rejects.toThrow('disk is full');
    expect(store.paths()).toEqual(before);
    expect(memo().durationMs).toBe(10_000);
    const m4a = await oneMemo();
    await expect(m4a.library.trim(m4a.memo(), 0, 1000, OPTS)).rejects.toThrow('Trim works on WebM memos.');
    vi.restoreAllMocks();
  });
});
