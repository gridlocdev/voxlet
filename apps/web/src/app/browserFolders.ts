import {
  BrowserStore,
  FileListStore,
  MemoryStore,
  READ_ONLY_FOLDER,
  canPickFolderFiles,
  persistStorage,
  privateFolder,
  type MemoStore,
} from '@voxlet/ui';
import type { FolderChooser, Notice } from './host.ts';

/** What the browser's folder chooser needs from the window. */
export interface BrowserFoldersHost {
  /** Shows the store's memos. */
  open(store: MemoStore): Promise<void>;
  say(text: string, options?: Omit<Notice, 'text'>): void;
}

export interface BrowserFolders extends FolderChooser {
  /** Opens the browser's own storage, as every visit starts. */
  start(): Promise<void>;
}

/** Shown when the browser can open no folder at all. */
export const NO_FOLDERS =
  'This browser can’t open a folder, so your memos stay in its own storage. To keep them in a folder, use the Voxlet desktop app or the NAS server.';

/** The File System Access API's folder picker, where the browser has it (Chrome and Edge). */
type DirectoryPicker = (options: {
  id?: string;
  mode?: 'read' | 'readwrite';
}) => Promise<FileSystemDirectoryHandle>;

function directoryPicker(win: Window): DirectoryPicker | null {
  const picker = (win as Window & { showDirectoryPicker?: DirectoryPicker }).showDirectoryPicker;
  return typeof picker === 'function' ? picker.bind(win) : null;
}

/**
 * Picks a folder with `<input type="file" webkitdirectory>`, the way Firefox and Safari open one (PRD §18).
 * Gives every file under it, or null when the user cancelled. Browsers that never fire `cancel` leave the promise
 * pending, which holds nothing else up.
 */
export function pickFolderFiles(doc: Document = document): Promise<File[] | null> {
  return new Promise((resolve) => {
    const input = doc.createElement('input');
    input.type = 'file';
    input.webkitdirectory = true;
    input.multiple = true;
    input.hidden = true;
    const done = (files: File[] | null) => {
      input.remove();
      resolve(files);
    };
    input.addEventListener('change', () => done(input.files ? [...input.files] : null), { once: true });
    input.addEventListener('cancel', () => done(null), { once: true });
    doc.body.append(input);
    input.click();
  });
}

/**
 * Memo folders in a plain browser (PRD §18). Every visit starts with the memos in the browser's own storage.
 * Open Memo Folder picks a folder on disk, chosen by what the browser can do: the folder picker (read and write),
 * else the folder file input (read-only, forgotten when the page closes), else a notice naming the desktop app
 * and the NAS server.
 */
export function browserFolders(host: BrowserFoldersHost, win: Window = window): BrowserFolders {
  const start = async () => {
    const folder = await privateFolder();
    if (!folder) {
      await host.open(new MemoryStore('This window'));
      host.say(
        'This browser doesn’t let Voxlet keep anything, so memos last only while this window is open.',
        {
          tone: 'error',
        },
      );
      return;
    }
    void persistStorage();
    await host.open(new BrowserStore(folder, true));
  };
  return {
    inBrowser: true,
    start,
    useDefault: start,
    choose: async () => {
      const picker = directoryPicker(win);
      if (picker) {
        let handle: FileSystemDirectoryHandle;
        try {
          handle = await picker({ id: 'voxlet-memos', mode: 'readwrite' });
        } catch (e) {
          if (e instanceof DOMException && e.name === 'AbortError') return;
          throw e;
        }
        await host.open(new BrowserStore(handle));
        return;
      }
      if (!canPickFolderFiles()) {
        host.say(NO_FOLDERS);
        return;
      }
      // The browser reads the whole folder before it hands it over, which can take a while.
      host.say('Reading the folder…');
      const files = await pickFolderFiles(win.document);
      if (!files) return;
      await host.open(new FileListStore(files));
      host.say(READ_ONLY_FOLDER, { sticky: true });
    },
  };
}
