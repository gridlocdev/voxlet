import { describe, expect, it } from 'vitest';
import { TRASH_DIR } from '@voxlet/core';
import { makeApp, type TestApp } from './helpers.ts';
import { webmFixture } from './webmFixture.ts';

const FILES = {
  '2026-11-17 0930 Idea.webm': '',
  '2026-11-17 0930 Idea.json': JSON.stringify({
    voxlet: 1,
    id: 'm_20261117T093000Z_000001',
    title: 'Idea',
    created: '2026-11-17T09:30:00.000Z',
    durationMs: 10_000,
    audio: '2026-11-17 0930 Idea.webm',
    mime: 'audio/webm;codecs=opus',
    peaks: '',
    transcript: null,
    modified: '2026-11-17T09:30:00.000Z',
  }),
};

async function withWebm(): Promise<TestApp> {
  const t = await makeApp({}, {}, FILES);
  await t.store.write('2026-11-17 0930 Idea.webm', webmFixture(500));
  await t.app.refresh();
  await t.app.select(t.app.memos.value[0]!.key);
  return t;
}

describe('trim (PRD §7)', () => {
  it('⌘T opens the trim view; Trim keeps the range, and Undo and Redo work', async () => {
    const t = await withWebm();
    t.catalog.run('edit.trim');
    expect(t.app.edits.trim.value).toMatchObject({ startMs: 0, endMs: 10_000 });
    expect(t.app.blocked()).toBe(true);
    t.app.edits.setTrim('start', 2000);
    t.app.edits.setTrim('end', 5000);
    await t.app.edits.saveTrim();
    expect(t.app.memos.value[0]!.durationMs).toBe(3000);
    expect(t.app.notice.value?.text).toBe('Trimmed “Idea”.');
    expect(t.store.paths().filter((p) => p.startsWith(TRASH_DIR))).toHaveLength(2);
    t.catalog.run('edit.undo');
    await t.app.whenSaved();
    expect(t.app.memos.value[0]!.durationMs).toBe(10_000);
    expect(t.store.paths().filter((p) => p.startsWith(TRASH_DIR))).toEqual([]);
    t.catalog.run('edit.redo');
    await t.app.whenSaved();
    expect(t.app.memos.value[0]!.durationMs).toBe(3000);
  });

  it('keeps the handles half a second apart; Cancel changes nothing', async () => {
    const t = await withWebm();
    t.app.edits.startTrim();
    t.app.edits.setTrim('end', 1000);
    t.app.edits.setTrim('start', 900);
    expect(t.app.edits.trim.value).toMatchObject({ startMs: 500, endMs: 1000 });
    t.catalog.run('edit.trim');
    expect(t.app.edits.trim.value).toBeNull();
    expect(t.app.memos.value[0]!.durationMs).toBe(10_000);
  });

  it('only other playback commands run while it is open', async () => {
    const t = await withWebm();
    t.app.edits.startTrim();
    expect(t.catalog.gate!(t.catalog.get('edit.delete')!)).toBe(false);
    expect(t.catalog.gate!(t.catalog.get('playback.toggle')!)).toBe(true);
  });

  it('turns Trim off for other formats and says why where it is listed', async () => {
    const t = await makeApp(
      {},
      {},
      {
        '2026-11-17 0930 Voice Memo.m4a': 'abc',
        '2026-11-17 0930 Voice Memo.json': FILES['2026-11-17 0930 Idea.json']
          .replace('Idea.webm', 'Voice Memo.m4a')
          .replace('audio/webm;codecs=opus', 'audio/mp4'),
      },
    );
    await t.app.select(t.app.memos.value[0]!.key);
    const trim = t.catalog.get('edit.trim')!;
    expect(t.catalog.isEnabled(trim)).toBe(false);
    expect(t.catalog.whyDisabled(trim)).toBe('Trim works on WebM memos');
    t.app.edits.startTrim();
    expect(t.app.edits.trim.value).toBeNull();
    expect(t.app.notice.value?.text).toBe('Trim works on WebM memos.');
  });
});
