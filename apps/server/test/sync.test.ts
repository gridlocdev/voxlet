// Sync (PRD §12) between a folder here (in memory) and a real server over a throwaway folder.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Library, MemoryStore, NasStore, SyncEngine, type Recording } from '@voxlet/ui';
import { createServer } from '../src/index.ts';

const temp = mkdtempSync(path.join(tmpdir(), 'voxlet-sync-'));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
const NOW = new Date('2026-11-19T15:00:00Z');
let n = 0;

let dir: string;
let base: string;
let close: () => Promise<void>;
let here: Library;
let there: Library;
let engine: SyncEngine;

const recording = (at: string, bytes = [1, 2, 3]): Recording => ({
  bytes: Uint8Array.from(bytes),
  mime: 'audio/mp4',
  startedAt: new Date(at),
  durationMs: 4200,
  peaks: '',
});
const OPTS = { now: NOW, timeZone: 'UTC' };
const files = (d: string) =>
  readdirSync(d)
    .filter((f) => !f.startsWith('.'))
    .sort();

beforeEach(async () => {
  dir = path.join(temp, `nas ${++n}`);
  mkdirSync(dir);
  const server = createServer({
    dir,
    staticDir: null,
    token: 't',
    allowedHosts: [],
    version: '1',
    now: () => NOW,
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  close = () => new Promise((r) => server.close(() => r()));
  here = new Library(new MemoryStore());
  there = new Library(new NasStore('Memos', 't', base));
  engine = new SyncEngine(here, new NasStore('Memos', 't', base), {
    server: base,
    now: () => NOW,
    timeZone: 'UTC',
  });
});
afterEach(() => close());

describe('sync (§12)', () => {
  it('copies new memos both ways, and a second pass does nothing', async () => {
    await here.save(recording('2026-11-19T09:00:00Z'), { timeZone: 'UTC', title: 'Mine', random: 1 });
    await there.save(recording('2026-11-18T09:00:00Z', [4, 5]), {
      timeZone: 'UTC',
      title: 'Theirs',
      random: 2,
    });
    expect(await engine.pass()).toEqual({ conflicts: [], failed: [], changedHere: true });
    expect(files(dir)).toEqual([
      '2026-11-18 0900 Theirs.json',
      '2026-11-18 0900 Theirs.m4a',
      '2026-11-19 0900 Mine.json',
      '2026-11-19 0900 Mine.m4a',
    ]);
    expect(here.memos.value.map((m) => m.title).sort()).toEqual(['Mine', 'Theirs']);
    expect(await engine.pass()).toEqual({ conflicts: [], failed: [], changedHere: false });
  });

  it('carries a rename, a move and a delete made on one side to the other', async () => {
    const key = await here.save(recording('2026-11-19T09:00:00Z'), { timeZone: 'UTC', random: 1 });
    await engine.pass();
    await there.refresh();
    await there.rename(there.find(key)!, 'Kitchen idea', OPTS);
    await there.move(there.find(key)!, 'Ideas', OPTS);
    await engine.pass();
    expect(here.find(key)).toMatchObject({ title: 'Kitchen idea', folder: 'Ideas' });
    expect((here.store as MemoryStore).paths().filter((p) => !p.startsWith('.voxlet'))).toEqual([
      'Ideas/2026-11-19 0900 Kitchen idea.json',
      'Ideas/2026-11-19 0900 Kitchen idea.m4a',
    ]);

    await here.trash(here.find(key)!, NOW);
    expect(await engine.pass()).toMatchObject({ failed: [] });
    expect(files(path.join(dir, 'Ideas'))).toEqual([]);
    expect(existsSync(path.join(dir, '.voxlet', 'trash'))).toBe(true);
  });

  it('asks when both sides changed a memo; Keep Both keeps this one as a copy and takes theirs', async () => {
    const key = await here.save(recording('2026-11-19T09:00:00Z'), { timeZone: 'UTC', random: 1 });
    await engine.pass();
    await there.refresh();
    await there.rename(there.find(key)!, 'Their title', OPTS);
    await here.rename(here.find(key)!, 'My title', OPTS);
    const { conflicts } = await engine.pass();
    expect(conflicts).toEqual([{ id: key, title: 'My title', local: 'changed', remote: 'changed' }]);
    // Nothing was overwritten while it waits.
    expect(files(dir)).toEqual(['2026-11-19 0900 Their title.json', '2026-11-19 0900 Their title.m4a']);

    await engine.resolve(conflicts[0]!, 'both');
    expect(here.memos.value.map((m) => m.title).sort()).toEqual(['My title copy', 'Their title']);
    expect((await engine.pass()).conflicts).toEqual([]);
    expect(files(dir)).toEqual([
      '2026-11-19 0900 My title copy.json',
      '2026-11-19 0900 My title copy.m4a',
      '2026-11-19 0900 Their title.json',
      '2026-11-19 0900 Their title.m4a',
    ]);
  });

  it('Keep Mine sends this folder’s version over the server’s', async () => {
    const key = await here.save(recording('2026-11-19T09:00:00Z'), { timeZone: 'UTC', random: 1 });
    await engine.pass();
    await there.refresh();
    await there.rename(there.find(key)!, 'Their title', OPTS);
    await here.rename(here.find(key)!, 'My title', OPTS);
    const { conflicts } = await engine.pass();
    await engine.resolve(conflicts[0]!, 'mine');
    expect(files(dir)).toEqual(['2026-11-19 0900 My title.json', '2026-11-19 0900 My title.m4a']);
    expect((await engine.pass()).conflicts).toEqual([]);
  });

  it('remembers what was synced in the folder, for the next start', async () => {
    const key = await here.save(recording('2026-11-19T09:00:00Z'), { timeZone: 'UTC', random: 1 });
    await engine.pass();
    await there.refresh();
    await there.trash(there.find(key)!, NOW);
    const again = new SyncEngine(here, new NasStore('Memos', 't', base), {
      server: base,
      now: () => NOW,
      timeZone: 'UTC',
    });
    expect(await again.pass()).toMatchObject({ conflicts: [], changedHere: true });
    expect(here.memos.value).toEqual([]);
    // Another server starts from nothing synced: its memos are new, not deletions.
    const other = new SyncEngine(here, new NasStore('Memos', 't', base), {
      server: 'http://other/',
      now: () => NOW,
    });
    expect(await other.pass()).toMatchObject({ conflicts: [], failed: [] });
  });
});
