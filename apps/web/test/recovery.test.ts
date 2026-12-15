import { afterEach, describe, expect, it, vi } from 'vitest';
import { TRASH_DIR } from '@voxlet/core';
import { Library, SPOOL_DIR } from '@voxlet/ui';
import { NOW, makeApp } from './helpers.ts';

afterEach(() => vi.unstubAllGlobals());

const LEFTOVER = {
  [`${SPOOL_DIR}/abc.json`]: JSON.stringify({ startedAt: '2026-11-17T09:30:00.000Z', mime: 'audio/mp4' }),
  [`${SPOOL_DIR}/abc.0000.part`]: 'audio',
};

const names = async (t: { store: { list(dir: string): Promise<{ name: string }[]> } }, dir: string) =>
  (await t.store.list(dir)).map((e) => e.name).sort();

describe('crash safety (PRD §5.4)', () => {
  it('writes a recording into the folder as it goes, and removes that once it is saved', async () => {
    const t = await makeApp();
    await t.app.recordings.toggle();
    t.mic.recorder!.chunk(new Uint8Array([1, 2]));
    t.mic.advance(2000);
    await vi.waitFor(async () => expect(await names(t, SPOOL_DIR)).toHaveLength(2));
    await t.app.recordings.toggle();
    expect(t.app.memos.value).toHaveLength(1);
    expect(await names(t, SPOOL_DIR)).toEqual([]);
  });

  it('keeps the spool of a recording whose save failed, and doesn’t offer it back as unfinished', async () => {
    const t = await makeApp();
    await t.app.recordings.toggle();
    t.mic.recorder!.chunk(new Uint8Array([1, 2]));
    t.mic.advance(2000);
    await vi.waitFor(async () => expect(await names(t, SPOOL_DIR)).toHaveLength(2));
    const real = t.store.write.bind(t.store);
    const write = vi
      .spyOn(t.store, 'write')
      .mockImplementation((path, ...rest) =>
        path.startsWith(SPOOL_DIR) ? real(path, ...rest) : Promise.reject(new Error('The disk is full.')),
      );
    await t.app.recordings.toggle();
    write.mockRestore();
    expect(t.app.recordings.unsaved.value).toHaveLength(1);
    expect(await names(t, SPOOL_DIR)).toHaveLength(2);
    t.app.attach(new Library(t.store));
    await t.app.whenSaved();
    expect(t.app.recovery.leftover.value).toBeNull();
    await t.app.recordings.saveUnsaved();
    expect(await names(t, SPOOL_DIR)).toEqual([]);
  });

  it('asks about a recording that didn’t finish; Save It makes it a memo', async () => {
    const t = await makeApp({}, {}, LEFTOVER);
    await t.app.whenSaved();
    expect(t.app.recovery.leftover.value?.recording.startedAt).toEqual(new Date('2026-11-17T09:30:00.000Z'));
    expect(t.app.blocked()).toBe(true);
    await t.app.recovery.save();
    expect(t.app.recovery.leftover.value).toBeNull();
    expect(t.app.memos.value.map((m) => m.title)).toEqual(['New Recording']);
    expect(t.app.memos.value[0]!.audioPath).toMatch(/^2026-11-17 0930 New Recording\.m4a$/);
    expect(t.app.notice.value?.text).toBe('Saved “New Recording”.');
    expect(await names(t, SPOOL_DIR)).toEqual([]);
  });

  it('asks a little later about one cut off a moment ago, which still looks like another window’s', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const t = await makeApp();
      const left = Object.entries(LEFTOVER);
      for (const [path, text] of left) await t.store.write(path, new TextEncoder().encode(text));
      const list = t.store.list.bind(t.store);
      let written = NOW;
      vi.spyOn(t.store, 'list').mockImplementation(async (dir) =>
        (await list(dir)).map((e) => (dir === SPOOL_DIR ? { ...e, modified: written } : e)),
      );
      t.app.attach(new Library(t.store));
      await t.app.whenSaved();
      expect(t.app.recovery.leftover.value).toBeNull();
      // Nobody has written to it since.
      written -= 11_000;
      await vi.advanceTimersByTimeAsync(11_000);
      await t.app.whenSaved();
      expect(t.app.recovery.leftover.value?.id).toBe('abc');
    } finally {
      vi.useRealTimers();
    }
  });

  it('doesn’t ask again about one it has asked about', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const t = await makeApp({}, {}, LEFTOVER);
      await t.app.whenSaved();
      const first = t.app.recovery.leftover.value;
      expect(first).not.toBeNull();
      await vi.advanceTimersByTimeAsync(11_000);
      await t.app.whenSaved();
      expect(t.app.recovery.leftover.value).toBe(first);
      await t.app.recovery.save();
      expect(t.app.recovery.leftover.value).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('says Saved only once the unfinished recording is tidied up', async () => {
    const t = await makeApp({}, {}, LEFTOVER);
    await t.app.whenSaved();
    const real = t.store.remove.bind(t.store);
    const noticesWhileTidying: (string | undefined)[] = [];
    vi.spyOn(t.store, 'remove').mockImplementation(async (path) => {
      noticesWhileTidying.push(t.app.notice.value?.text);
      return real(path);
    });
    await t.app.recovery.save();
    expect(noticesWhileTidying.length).toBeGreaterThan(0);
    expect(noticesWhileTidying.filter((n) => n?.startsWith('Saved'))).toEqual([]);
    expect(t.app.notice.value?.text).toBe('Saved “New Recording”.');
    expect(await names(t, SPOOL_DIR)).toEqual([]);
  });

  it('Discard moves the unfinished recording to the trash', async () => {
    const t = await makeApp({}, {}, LEFTOVER);
    await t.app.whenSaved();
    await t.app.recovery.discard();
    expect(t.app.memos.value).toEqual([]);
    expect(await names(t, SPOOL_DIR)).toEqual([]);
    expect(await names(t, TRASH_DIR)).toHaveLength(2);
  });

  it('keeps the spool when saving it fails, so the next start asks again', async () => {
    const t = await makeApp({}, {}, LEFTOVER);
    await t.app.whenSaved();
    vi.spyOn(t.store, 'write').mockRejectedValueOnce(new Error('The disk is full.'));
    await t.app.recovery.save();
    expect(t.app.notice.value?.tone).toBe('error');
    expect(await names(t, SPOOL_DIR)).toHaveLength(2);
  });

  it('Escape leaves it for the next start', async () => {
    const t = await makeApp({}, {}, LEFTOVER);
    await t.app.whenSaved();
    t.app.recovery.later();
    expect(t.app.recovery.leftover.value).toBeNull();
    expect(await names(t, SPOOL_DIR)).toHaveLength(2);
  });
});

describe('sleep (PRD §5.4)', () => {
  it('stops and saves the recording, and says why', async () => {
    const t = await makeApp();
    await t.app.recordings.toggle();
    t.mic.advance(2000);
    await t.app.recordings.suspend();
    expect(t.app.memos.value).toHaveLength(1);
    expect(t.app.notice.value?.text).toBe('Recording stopped: the computer went to sleep.');
  });
});

describe('input device (PRD §5.3)', () => {
  it('records from the default microphone when the chosen one isn’t connected, and says so', async () => {
    const t = await makeApp({ inputDevice: 'usb-1', inputLabel: 'Desk Mic' });
    t.mic.unplugged = ['usb-1'];
    await t.app.recordings.toggle();
    expect(t.app.recorder.state.value).toBe('recording');
    expect(t.app.notice.value?.text).toBe('Using the default microphone; Desk Mic isn’t connected.');
  });

  it('remembers the chosen microphone’s name', async () => {
    const t = await makeApp();
    t.app.inputs.value = [{ id: 'usb-1', label: 'Desk Mic' }];
    t.app.chooseInput('usb-1');
    expect(t.app.settings.value).toMatchObject({ inputDevice: 'usb-1', inputLabel: 'Desk Mic' });
    t.app.chooseInput(null);
    expect(t.app.settings.value).toMatchObject({ inputDevice: null, inputLabel: null });
  });
});
