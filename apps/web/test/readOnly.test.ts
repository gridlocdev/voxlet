import { afterEach, describe, expect, it, vi } from 'vitest';
import { BrowserStore, FileListStore, Library, READ_ONLY_FOLDER, type MemoStore } from '@voxlet/ui';
import { NO_FOLDERS, browserFolders } from '../src/index.ts';
import { makeApp } from './helpers.ts';

afterEach(() => vi.unstubAllGlobals());

function picked(path: string, text: string): File {
  const file = new File([text], path.slice(path.lastIndexOf('/') + 1));
  Object.defineProperty(file, 'webkitRelativePath', { value: path });
  return file;
}

const MEMO = JSON.stringify({
  voxlet: 1,
  id: 'm_20261117T091500Z_000001',
  title: 'Groceries',
  created: '2026-11-17T09:15:00Z',
  durationMs: 2000,
  audio: '2026-11-17 0915 Groceries.webm',
  mime: 'audio/webm;codecs=opus',
  peaks: '',
  modified: '2026-11-17T09:15:00Z',
});
const FILES = [
  picked('Memos/2026-11-17 0915 Groceries.webm', 'audio'),
  picked('Memos/2026-11-17 0915 Groceries.json', MEMO),
];

/** Commands that change the folder: each is off in a read-only folder, with the reason. */
const WRITES = [
  'record.toggle',
  'file.trash',
  'folder.new',
  'edit.rename',
  'edit.trim',
  'edit.delete',
  'edit.move',
  'edit.transcribe',
];

describe('a read-only folder (PRD §18)', () => {
  it('turns off every command that writes, says why, and still plays and searches', async () => {
    const t = await makeApp();
    t.app.attach(new Library(new FileListStore(FILES)));
    await t.app.refresh();
    await t.app.select(t.app.memos.value[0]!.key);
    expect(t.app.readOnly.value).toBe(READ_ONLY_FOLDER);
    expect(t.app.recordBlocked.value).toBe(READ_ONLY_FOLDER);
    for (const id of WRITES) {
      const c = t.catalog.get(id)!;
      expect([id, t.catalog.isEnabled(c), t.catalog.whyDisabled(c)]).toEqual([
        id,
        false,
        'The folder is open read-only',
      ]);
    }
    for (const id of ['playback.toggle', 'playback.forward', 'edit.find', 'list.next'])
      expect([id, t.catalog.isEnabled(t.catalog.get(id)!)]).toEqual([id, true]);
  });

  it('turns them on again in a folder that can be written', async () => {
    const t = await makeApp();
    await t.app.select(null);
    expect(t.app.readOnly.value).toBeNull();
    expect(t.catalog.whyDisabled(t.catalog.get('folder.new')!)).toBeNull();
    expect(t.catalog.isEnabled(t.catalog.get('folder.new')!)).toBe(true);
  });
});

/** A window with only what the chooser looks at. */
function fakeWindow(options: { picker?: () => Promise<unknown>; picked?: File[] | null }): Window {
  const events = new EventTarget();
  const input = Object.assign(events, {
    type: '',
    webkitdirectory: false,
    multiple: false,
    hidden: false,
    files: null as File[] | null,
    remove: vi.fn(),
    click() {
      input.files = options.picked ?? null;
      queueMicrotask(() => events.dispatchEvent(new Event(options.picked ? 'change' : 'cancel')));
    },
  });
  const document = { createElement: () => input, body: { append: vi.fn() } };
  return {
    document,
    ...(options.picker ? { showDirectoryPicker: options.picker } : {}),
  } as unknown as Window;
}

function chooser(win: Window) {
  const opened: MemoStore[] = [];
  const said: string[] = [];
  const folders = browserFolders(
    { open: (store) => (opened.push(store), Promise.resolve()), say: (text) => said.push(text) },
    win,
  );
  return { folders, opened, said };
}

describe('Open Memo Folder in a browser picks by feature (PRD §18)', () => {
  it('uses the folder picker where there is one, for a folder it can write', async () => {
    const handle = { name: 'Memos' } as FileSystemDirectoryHandle;
    const picker = vi.fn(() => Promise.resolve(handle));
    const t = chooser(fakeWindow({ picker }));
    await t.folders.choose();
    expect(picker).toHaveBeenCalledWith({ id: 'voxlet-memos', mode: 'readwrite' });
    expect(t.opened).toHaveLength(1);
    expect(t.opened[0]).toBeInstanceOf(BrowserStore);
    expect(t.opened[0]!.readOnly).toBeUndefined();
  });

  it('opens nothing when the picker is cancelled', async () => {
    const picker = () => Promise.reject(new DOMException('The user aborted a request.', 'AbortError'));
    const t = chooser(fakeWindow({ picker }));
    await t.folders.choose();
    expect(t.opened).toEqual([]);
  });

  it('falls back to the folder file input, read-only, and says so', async () => {
    vi.stubGlobal('HTMLInputElement', class {});
    Object.defineProperty(HTMLInputElement.prototype, 'webkitdirectory', { value: false });
    const t = chooser(fakeWindow({ picked: FILES }));
    await t.folders.choose();
    expect(t.opened).toHaveLength(1);
    expect(t.opened[0]).toBeInstanceOf(FileListStore);
    expect(t.opened[0]!.name).toBe('Memos');
    expect(t.said).toEqual(['Reading the folder…', READ_ONLY_FOLDER]);
  });

  it('opens nothing when the file input is cancelled', async () => {
    vi.stubGlobal('HTMLInputElement', class {});
    Object.defineProperty(HTMLInputElement.prototype, 'webkitdirectory', { value: false });
    const t = chooser(fakeWindow({ picked: null }));
    await t.folders.choose();
    expect(t.opened).toEqual([]);
  });

  it('names the desktop app and the NAS server when the browser can open no folder', async () => {
    const t = chooser(fakeWindow({}));
    await t.folders.choose();
    expect(t.opened).toEqual([]);
    expect(t.said).toEqual([NO_FOLDERS]);
    expect(NO_FOLDERS).toMatch(/desktop app/);
    expect(NO_FOLDERS).toMatch(/NAS server/);
  });
});
