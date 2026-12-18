import { describe, expect, it } from 'vitest';
import { TRASH_DIR, writeMetadata } from '@voxlet/core';
import { makeApp, record, type TestApp } from './helpers.ts';

const titles = (t: TestApp) => t.app.memos.value.map((m) => m.title);
const settle = (t: TestApp) => t.app.whenSaved();

async function withMemos(n: number): Promise<TestApp> {
  const t = await makeApp();
  for (let i = 0; i < n; i++) await record(t, 2000);
  await settle(t);
  return t;
}

describe('rename (PRD §8)', () => {
  it('Enter edits the selected title; saving renames the files; Undo and Redo work', async () => {
    const t = await withMemos(1);
    t.catalog.run('edit.rename');
    expect(t.app.edits.renaming.value).toBe(t.app.selected.value);
    await t.app.edits.finishRename('  Kitchen idea ');
    expect(titles(t)).toEqual(['Kitchen idea']);
    expect(t.store.paths().filter((p) => !p.startsWith('.voxlet'))).toEqual([
      expect.stringMatching(/ Kitchen idea\.json$/),
      expect.stringMatching(/ Kitchen idea\.webm$/),
    ]);
    t.catalog.run('edit.undo');
    await settle(t);
    expect(titles(t)).toEqual(['New Recording']);
    t.catalog.run('edit.redo');
    await settle(t);
    expect(titles(t)).toEqual(['Kitchen idea']);
  });

  it('an empty title or Escape changes nothing and records no undo step', async () => {
    const t = await withMemos(1);
    t.app.edits.startRename();
    await t.app.edits.finishRename('   ');
    t.app.edits.startRename();
    t.app.edits.cancelRename();
    expect(titles(t)).toEqual(['New Recording']);
    expect(t.app.edits.canUndo.value).toBe(false);
  });

  it('a failed rename says so and leaves the files', async () => {
    const t = await withMemos(1);
    const before = t.store.paths();
    t.store.failWrites.add(before.find((p) => p.endsWith('.json'))!.replace('New Recording', 'X'));
    t.app.edits.startRename();
    await t.app.edits.finishRename('X');
    expect(t.app.notice.value).toMatchObject({
      tone: 'error',
      text: expect.stringContaining('Couldn’t rename “New Recording”'),
    });
    expect(t.store.paths()).toEqual(before);
  });
});

describe('conflicts (PRD §10)', () => {
  async function conflicted(): Promise<TestApp> {
    const t = await withMemos(1);
    const memo = t.app.selectedMemo.value!;
    t.store.touch(memo.metaPath!, writeMetadata({ ...memo.meta!, title: 'Theirs' }));
    t.app.edits.startRename();
    await t.app.edits.finishRename('Mine');
    return t;
  }

  it('asks before writing over a change made elsewhere, and blocks other commands', async () => {
    const t = await conflicted();
    expect(t.app.edits.conflict.value).toMatchObject({ what: ['title'], title: 'Mine' });
    expect(t.app.blocked()).toBe(true);
  });

  it('Keep Both saves this window’s version as “<title> copy”', async () => {
    const t = await conflicted();
    await t.app.edits.keepBoth();
    expect(titles(t).sort()).toEqual(['Mine copy', 'Theirs']);
  });

  it('Keep Mine goes ahead; Use Theirs shows theirs', async () => {
    const t = await conflicted();
    await t.app.edits.keepMine();
    expect(titles(t)).toEqual(['Mine']);
    const u = await conflicted();
    await u.app.edits.useTheirs();
    expect(titles(u)).toEqual(['Theirs']);
  });
});

describe('delete and trash (PRD §9, §13)', () => {
  it('⌘⌫ trashes the selected memo, selects the next, and Undo brings it back', async () => {
    const t = await withMemos(2);
    const [first, second] = t.app.memos.value;
    await t.app.select(first!.key);
    t.catalog.run('edit.delete');
    await settle(t);
    expect(t.app.memos.value.map((m) => m.key)).toEqual([second!.key]);
    expect(t.app.selected.value).toBe(second!.key);
    expect(t.app.notice.value?.text).toBe(`Deleted “${first!.title}”.`);
    t.app.notice.value!.action!.run();
    await settle(t);
    expect(t.app.memos.value).toHaveLength(2);
    expect(t.app.selected.value).toBe(first!.key);
    t.catalog.run('edit.redo');
    await settle(t);
    expect(t.app.memos.value).toHaveLength(1);
  });

  it('Recently Deleted recovers, and deletes for good only after asking', async () => {
    const t = await withMemos(2);
    t.catalog.run('edit.delete');
    await settle(t);
    t.catalog.run('file.trash');
    await settle(t);
    expect(t.app.edits.trash.value).toHaveLength(1);
    await t.app.edits.recover(t.app.edits.trash.value[0]!);
    expect(t.app.memos.value).toHaveLength(2);
    expect(t.app.edits.trash.value).toEqual([]);

    t.catalog.run('edit.delete');
    await settle(t);
    await t.app.edits.loadTrash();
    t.app.edits.confirmForever.value = t.app.edits.trash.value[0]!;
    expect(t.app.blocked()).toBe(true);
    await t.app.edits.deleteForever();
    expect(t.app.edits.trash.value).toEqual([]);
    expect(t.store.paths().filter((p) => p.startsWith(TRASH_DIR))).toEqual([]);
  });

  it('Recently Deleted opened right after a deletion shows it', async () => {
    const t = await withMemos(1);
    t.catalog.run('edit.delete');
    t.catalog.run('file.trash');
    await settle(t);
    expect(t.app.edits.trash.value).toHaveLength(1);
  });

  it('empties trash older than 30 days when a folder opens', async () => {
    const t = await makeApp(
      {},
      {},
      {
        [`${TRASH_DIR}/old.m4a`]: 'a',
        [`${TRASH_DIR}/old.deleted.json`]: JSON.stringify({
          folder: '',
          base: 'old',
          deletedAt: '2020-01-01T00:00:00Z',
        }),
      },
    );
    await settle(t);
    expect(t.store.paths()).toEqual([]);
  });
});
