import { afterEach, describe, expect, it, vi } from 'vitest';
import { writeMetadata } from '@voxlet/core';
import { Library, MemoryStore, memorySettings } from '@voxlet/ui';
import { nativeMenu } from '../src/index.ts';
import { makeApp, noFolders, record } from './helpers.ts';

afterEach(() => vi.unstubAllGlobals());

describe('recording (PRD §5)', () => {
  it('saves a recording as a memo, selects it and says so', async () => {
    const t = await makeApp();
    await t.app.recordings.toggle();
    expect(t.app.recorder.state.value).toBe('recording');
    t.mic.advance(3000);
    await t.app.recordings.toggle();
    expect(t.app.recorder.state.value).toBe('idle');
    expect(t.mic.track.stopped).toBe(true);
    const memos = t.app.memos.value;
    expect(memos.map((m) => m.title)).toEqual(['New Recording']);
    expect(memos[0]!.durationMs).toBe(3000);
    expect(memos[0]!.audioPath).toMatch(/^\d{4}-\d\d-\d\d \d{4} New Recording\.webm$/);
    expect(t.app.selected.value).toBe(memos[0]!.key);
    expect(t.app.player.current.value).toBe(memos[0]!.key);
    expect(t.app.notice.value?.text).toBe('Saved “New Recording”.');
    const paths = (await t.store.list('')).map((e) => e.path).sort();
    expect(paths).toHaveLength(2);
    expect(paths[0]).toMatch(/\.json$/);
  });

  it('keeps a recording whose save failed, and Try Again saves it', async () => {
    const t = await makeApp();
    const write = vi.spyOn(t.store, 'write').mockRejectedValueOnce(new Error('The disk is full.'));
    await record(t, 2000);
    expect(t.app.memos.value).toEqual([]);
    expect(t.app.recordings.unsaved.value).toHaveLength(1);
    expect(t.app.notice.value).toMatchObject({
      text: 'The recording couldn’t be saved: The disk is full.',
      tone: 'error',
      action: { label: 'Try Again' },
    });
    expect(await t.app.whenSaved()).toBe(false);
    write.mockRestore();
    t.app.notice.value!.action!.run();
    await t.app.recordings.saveUnsaved(); // a second Try Again waits for the first instead of saving twice
    expect(t.app.recordings.unsaved.value).toEqual([]);
    expect(t.app.memos.value.map((m) => m.title)).toEqual(['New Recording']);
    expect(await t.app.whenSaved()).toBe(true);
  });

  it('saves into the folder the recording started in, even if another opened since', async () => {
    const t = await makeApp();
    await t.app.recordings.toggle();
    t.mic.advance(2000);
    const other = new MemoryStore('Other');
    t.app.attach(new Library(other));
    await t.app.recordings.toggle();
    expect(t.app.recordings.unsaved.value).toEqual([]);
    expect((await t.store.list('')).length).toBeGreaterThan(0);
    expect(await other.list('')).toEqual([]);
    expect(t.app.notice.value?.text).toBe('Saved into “Memos”.');
  });

  it('says closing would lose a recording while one is going, saving or unsaved', async () => {
    const t = await makeApp();
    expect(t.app.recordings.unsafeToClose).toBe(false);
    await t.app.recordings.toggle();
    expect(t.app.recordings.unsafeToClose).toBe(true);
    t.mic.advance(2000);
    const write = vi.spyOn(t.store, 'write').mockRejectedValueOnce(new Error('offline'));
    const saving = t.app.recordings.toggle();
    expect(t.app.recordings.unsafeToClose).toBe(true);
    await saving;
    expect(t.app.recordings.unsafeToClose).toBe(true);
    write.mockRestore();
    await t.app.recordings.saveUnsaved();
    expect(t.app.recordings.unsafeToClose).toBe(false);
  });

  it('closing saves the recording in progress, then lets the window close', async () => {
    const t = await makeApp();
    await t.app.recordings.toggle();
    t.mic.advance(2000);
    expect(await t.app.recordings.prepareToClose()).toBe(true);
    expect(t.app.memos.value).toHaveLength(1);
  });

  it('closing with an unsaved recording stays open once, then closes on the second try', async () => {
    const t = await makeApp();
    vi.spyOn(t.store, 'write').mockRejectedValue(new Error('The disk is full.'));
    await t.app.recordings.toggle();
    t.mic.advance(2000);
    expect(await t.app.recordings.prepareToClose()).toBe(false);
    expect(t.app.notice.value).toMatchObject({
      text: 'A recording couldn’t be saved. Close again to throw away, or try again.',
      action: { label: 'Try Again' },
    });
    expect(await t.app.recordings.prepareToClose()).toBe(true);
  });

  it('a second stop while the first is saving waits for it, and saves once', async () => {
    const t = await makeApp();
    await t.app.recordings.toggle();
    t.mic.advance(2000);
    const first = t.app.recordings.toggle();
    const second = t.app.playPause();
    const closing = t.app.whenSaved();
    await Promise.all([first, second]);
    expect(await closing).toBe(true);
    expect(t.app.memos.value).toHaveLength(1);
    expect(t.app.notice.value?.text).toBe('Saved “New Recording”.');
  });

  it('numbers later recordings and lists the newest first', async () => {
    const t = await makeApp();
    await record(t, 1000);
    await record(t, 1000);
    expect(t.app.memos.value.map((m) => m.title).sort()).toEqual(['New Recording', 'New Recording 2']);
  });

  it('drops a recording under half a second', async () => {
    const t = await makeApp();
    await record(t, 200);
    expect(t.app.memos.value).toEqual([]);
    expect(t.app.notice.value?.text).toBe('Recording too short.');
  });

  it('leaves paused time out of the length', async () => {
    const t = await makeApp();
    await t.app.recordings.toggle();
    t.mic.advance(1000);
    t.catalog.run('record.pause');
    expect(t.app.recorder.state.value).toBe('paused');
    t.mic.advance(5000);
    t.catalog.run('record.pause');
    t.mic.advance(1000);
    await t.app.recordings.toggle();
    expect(t.app.memos.value[0]!.durationMs).toBe(2000);
  });

  it('says why when the microphone is refused', async () => {
    const t = await makeApp();
    t.mic.refuse = Object.assign(new Error('denied'), { name: 'NotAllowedError' });
    await t.app.recordings.toggle();
    expect(t.app.recorder.state.value).toBe('idle');
    expect(t.app.notice.value).toMatchObject({
      tone: 'error',
      text: expect.stringMatching(/can’t use the microphone/),
    });
  });

  it('offers System Settings when macOS refuses the microphone', async () => {
    let opened = 0;
    const t = await makeApp(
      {},
      { mic: { ask: () => Promise.resolve(false), openSettings: () => void opened++ } },
    );
    await t.app.recordings.toggle();
    expect(t.app.recorder.state.value).toBe('idle');
    expect(t.app.notice.value?.action?.label).toBe('Open Privacy Settings');
    t.app.notice.value!.action!.run();
    expect(opened).toBe(1);
  });

  it('saves what it has when the microphone goes away', async () => {
    const t = await makeApp();
    await t.app.recordings.toggle();
    t.mic.advance(2000);
    t.mic.track.dispatchEvent(new Event('ended'));
    await vi.waitFor(() => expect(t.app.memos.value).toHaveLength(1));
    expect(t.app.notice.value?.text).toBe('Recording stopped: the microphone was disconnected.');
  });

  it('can’t record when the page can’t (plain http)', async () => {
    const t = await makeApp({}, { cantRecord: 'Recording needs HTTPS.' });
    expect(t.catalog.isEnabled(t.catalog.get('record.toggle')!)).toBe(false);
    await t.app.recordings.toggle();
    expect(t.app.notice.value?.text).toBe('Recording needs HTTPS.');
  });
});

describe('the list and the player (PRD §6)', () => {
  it('moves the selection with ↑ and ↓ and loads each memo', async () => {
    const t = await makeApp();
    await record(t, 1000);
    await record(t, 1000);
    const [first, second] = t.app.memos.value;
    await t.app.select(null);
    t.catalog.run('list.next');
    await vi.waitFor(() => expect(t.app.player.current.value).toBe(first!.key));
    t.catalog.run('list.next');
    await vi.waitFor(() => expect(t.app.player.current.value).toBe(second!.key));
    t.catalog.run('list.next');
    expect(t.app.selected.value).toBe(second!.key);
    t.catalog.run('list.previous');
    await vi.waitFor(() => expect(t.app.selected.value).toBe(first!.key));
  });

  it('plays and pauses with Space, the newest memo when none is selected', async () => {
    const t = await makeApp();
    await record(t, 1000);
    await t.app.select(null);
    await t.app.playPause();
    expect(t.app.player.playing.value).toBe(true);
    expect(t.audio.src).toBe('blob:1');
    await t.app.playPause();
    expect(t.app.player.playing.value).toBe(false);
  });

  it('Space stops and saves a recording', async () => {
    const t = await makeApp();
    await t.app.recordings.toggle();
    t.mic.advance(1500);
    await t.app.playPause();
    expect(t.app.memos.value).toHaveLength(1);
  });

  it('skips 15 seconds and keeps within the memo', async () => {
    const t = await makeApp();
    await record(t, 40_000);
    t.catalog.run('playback.forward');
    expect(t.app.player.positionMs.value).toBe(15_000);
    t.catalog.run('playback.forward');
    t.catalog.run('playback.forward');
    expect(t.app.player.positionMs.value).toBe(40_000);
    t.catalog.run('playback.back');
    expect(t.app.player.positionMs.value).toBe(25_000);
  });

  it('steps the speed with [ and ] and keeps it', async () => {
    const t = await makeApp();
    t.catalog.run('playback.faster');
    expect(t.app.settings.value.speed).toBe(1.25);
    expect(t.audio.playbackRate).toBe(1.25);
    t.catalog.run('playback.slower');
    t.catalog.run('playback.slower');
    expect(t.app.settings.value.speed).toBe(0.75);
  });

  it('takes settings saved in another window', async () => {
    const storage = memorySettings();
    const t = await makeApp({}, { settings: storage });
    storage.savedElsewhere({ theme: 'dark', speed: 1.5 });
    expect(t.app.settings.value).toMatchObject({ theme: 'dark', speed: 1.5 });
    expect(t.audio.playbackRate).toBe(1.5);
  });

  it('picks up memos added by something else', async () => {
    const t = await makeApp();
    await t.store.write('2026-11-16 0900 Call.webm', new Uint8Array([1]), { create: true });
    await t.app.refresh();
    expect(t.app.memos.value.map((m) => m.title)).toEqual(['Call']);
  });

  it('keeps playing a memo whose audio gains a metadata file from elsewhere', async () => {
    const t = await makeApp();
    await t.store.write('2026-11-16 0900 Call.webm', new Uint8Array([1]), { create: true });
    await t.app.refresh();
    const adopted = t.app.memos.value[0]!.key;
    await t.app.select(adopted);
    await t.app.player.toggle();
    expect(t.app.player.playing.value).toBe(true);
    const meta = writeMetadata({
      id: 'abc123',
      title: 'Call',
      created: '2026-11-16T09:00:00.000Z',
      durationMs: 1000,
      audio: '2026-11-16 0900 Call.webm',
      mime: 'audio/webm',
      peaks: '',
      transcript: null,
      modified: '2026-11-16T09:00:00.000Z',
      extra: {},
    });
    await t.store.write('2026-11-16 0900 Call.json', new TextEncoder().encode(meta), { create: true });
    await t.app.refresh();
    const key = t.app.memos.value[0]!.key;
    expect(key).not.toBe(adopted);
    expect(t.app.selected.value).toBe(key);
    expect(t.app.player.current.value).toBe(key);
    expect(t.app.player.playing.value).toBe(true);
  });
});

describe('dialogs and the folder prompt', () => {
  it('runs only the open dialog’s own command', async () => {
    const t = await makeApp();
    t.catalog.run('app.settings');
    expect(t.app.dialog.value).toBe('settings');
    expect(t.app.blocked()).toBe(true);
    expect(t.catalog.gate!(t.catalog.get('record.toggle')!)).toBe(false);
    expect(t.catalog.gate!(t.catalog.get('app.settings')!)).toBe(true);
    t.catalog.run('app.settings');
    expect(t.app.dialog.value).toBeNull();
  });

  it('lists the microphones when Settings opens', async () => {
    const t = await makeApp({}, { listInputs: () => Promise.resolve([{ id: 'a', label: 'USB Mic' }]) });
    t.app.toggle('settings');
    await vi.waitFor(() => expect(t.app.inputs.value).toEqual([{ id: 'a', label: 'USB Mic' }]));
  });

  it('blocks every command while the folder prompt is up', async () => {
    const t = await makeApp({}, { folders: noFolders });
    t.app.folderPrompt.value = { missing: null };
    expect(t.catalog.all.filter((c) => t.catalog.gate!(c))).toEqual([]);
  });
});

describe('the menu bar (PRD §17)', () => {
  it('has the app’s menus in order, without keys-only commands', async () => {
    const t = await makeApp({}, { folders: noFolders });
    const menu = nativeMenu(t.catalog);
    const menus = menu.map((m) => ('submenu' in m ? m : { label: '', submenu: [] }));
    expect(menus.map((m) => m.label)).toEqual(['File', 'Edit', 'Playback', 'View', 'Help']);
    const ids = menus.flatMap((m) => m.submenu ?? []).map((i) => ('command' in i ? i.command : undefined));
    expect(ids).toContain('file.openFolder');
    expect(ids).toContain('view.sidebar');
    expect(ids).not.toContain('list.next');
  });

  it('disables everything but the open dialog’s own command', async () => {
    const t = await makeApp({}, { folders: noFolders });
    t.app.toggle('settings');
    const enabled = nativeMenu(t.catalog)
      .flatMap((m) => ('submenu' in m ? (m.submenu ?? []) : []))
      .filter((i) => 'command' in i && i.enabled)
      .map((i) => ('command' in i ? i.command : undefined));
    expect(enabled).toEqual(['app.settings']);
  });

  it('names plain keys the way each system does', async () => {
    const t = await makeApp();
    const item = (mac: boolean) =>
      nativeMenu(t.catalog, mac)
        .flatMap((m) => ('submenu' in m ? (m.submenu ?? []) : []))
        .find((i) => 'command' in i && i.command === 'playback.back');
    const label = (mac: boolean) => {
      const found = item(mac);
      return found && 'label' in found ? found.label : undefined;
    };
    expect(label(true)).toBe('Back 15 Seconds\t←');
    expect(label(false)).not.toContain('←');
  });

  it('has no Open Memo Folder in the browser', async () => {
    const t = await makeApp();
    expect(t.catalog.get('file.openFolder')).toBeUndefined();
  });
});
