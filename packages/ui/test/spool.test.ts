import { describe, expect, it } from 'vitest';
import { TRASH_DIR } from '@voxlet/core';
import {
  MemoryStore,
  PART_CHUNKS,
  RecordingSpool,
  SPOOL_DIR,
  findLeftovers,
  removeLeftover,
  trashLeftover,
  type MemoStore,
} from '../src/index.ts';

const STARTED = new Date('2026-11-17T09:30:00Z');
const SOURCE = { startedAt: STARTED, mime: 'audio/mp4' };
/** Far enough after the memory store's clock that no spool looks like one still being written. */
const LATER = 1e12;

const chunk = (n: number) => new Blob([new Uint8Array([n])]);
const paths = async (store: MemoStore, dir: string) => (await store.list(dir)).map((e) => e.name).sort();

describe('RecordingSpool (PRD §5.4)', () => {
  it('keeps every chunk in order across parts, so a crash loses nothing already handed over', async () => {
    const store = new MemoryStore();
    const spool = new RecordingSpool(store, SOURCE, (e) => {
      throw e;
    });
    const count = PART_CHUNKS + 5;
    for (let i = 0; i < count; i++) spool.add(chunk(i % 256));
    await spool.flushed();
    expect(await paths(store, SPOOL_DIR)).toEqual([
      `${spool.id}.0000.part`,
      `${spool.id}.0001.part`,
      `${spool.id}.json`,
    ]);
    // The app stops here without saving: the next start finds it.
    const [leftover] = await findLeftovers(store, LATER);
    expect(leftover!.recording.bytes).toEqual(Uint8Array.from({ length: count }, (_, i) => i % 256));
    expect(leftover!.recording.startedAt).toEqual(STARTED);
    expect(leftover!.recording.mime).toBe('audio/mp4');
  });

  it('removes all of itself once the recording is saved', async () => {
    const store = new MemoryStore();
    const spool = new RecordingSpool(store, SOURCE, () => undefined);
    spool.add(chunk(1));
    await spool.discard();
    expect(await paths(store, SPOOL_DIR)).toEqual([]);
  });

  it('says once when it can’t write, and keeps taking chunks', async () => {
    const store = new MemoryStore();
    const failing: MemoStore = Object.assign(Object.create(store) as MemoStore, {
      write: () => Promise.reject(new Error('disk full')),
    });
    const errors: unknown[] = [];
    const spool = new RecordingSpool(failing, SOURCE, (e) => errors.push(e));
    spool.add(chunk(1));
    spool.add(chunk(2));
    await spool.flushed();
    expect(errors).toHaveLength(1);
  });
});

describe('findLeftovers (PRD §5.4)', () => {
  it('skips this window’s own spools and ones written moments ago', async () => {
    const store = new MemoryStore();
    const spool = new RecordingSpool(store, SOURCE, () => undefined);
    spool.add(chunk(1));
    await spool.flushed();
    expect(await findLeftovers(store, LATER, new Set([spool.id]))).toEqual([]);
    expect(await findLeftovers(store, 0)).toEqual([]);
    expect(await findLeftovers(store, LATER)).toHaveLength(1);
  });

  it('clears away a spool with no audio in it', async () => {
    const store = new MemoryStore('Memos', {
      [`${SPOOL_DIR}/abc.json`]: JSON.stringify({ startedAt: STARTED.toISOString(), mime: 'audio/mp4' }),
    });
    expect(await findLeftovers(store, LATER)).toEqual([]);
    expect(await paths(store, SPOOL_DIR)).toEqual([]);
  });

  it('still offers the audio when its details file is missing', async () => {
    const store = new MemoryStore('Memos', { [`${SPOOL_DIR}/abc.0000.part`]: 'audio' });
    const [leftover] = await findLeftovers(store, LATER);
    expect(leftover!.recording.bytes.length).toBe(5);
  });

  it('moves a discarded one to the trash and removes its spool', async () => {
    const store = new MemoryStore('Memos', {
      [`${SPOOL_DIR}/abc.json`]: JSON.stringify({ startedAt: STARTED.toISOString(), mime: 'audio/mp4' }),
      [`${SPOOL_DIR}/abc.0000.part`]: 'audio',
    });
    const [leftover] = await findLeftovers(store, LATER);
    await trashLeftover(store, leftover!, new Date(LATER), 'UTC');
    expect(await paths(store, SPOOL_DIR)).toEqual([]);
    expect(await paths(store, TRASH_DIR)).toEqual([
      '2026-11-17 0930 Unfinished recording.deleted.json',
      '2026-11-17 0930 Unfinished recording.m4a',
    ]);
    await expect(removeLeftover(store, leftover!)).rejects.toThrow();
  });
});
