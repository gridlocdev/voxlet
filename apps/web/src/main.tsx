import { effect } from '@preact/signals';
import { render } from 'preact';
import '@voxlet/ui/styles.css';
import './app.css';
import {
  Library,
  NasStore,
  NasTranscriber,
  NativeStore,
  Recorder,
  browserInputs,
  browserRecorderHost,
  every,
  listenForKeys,
  makeControlsTabStops,
  localSettings,
  nasInfo,
  saveNasToken,
  savedNasToken,
  servedByNas,
  type MemoStore,
  type Transcriber,
} from '@voxlet/ui';
import { App } from './app/App.tsx';
import { browserFolders } from './app/browserFolders.ts';
import { buildCommands } from './app/commands.ts';
import { desktopTranscriber } from './app/desktopTranscriber.ts';
import { namedInputs, namedMicrophones } from './app/microphones.ts';
import { desktopRecorderHost } from './app/systemAudio.ts';
import { AppController, type ControllerOptions } from './app/controller.ts';
import type { FolderChooser } from './app/host.ts';
import { TokenPrompt } from './app/TokenPrompt.tsx';
import { bridgeFetch, nativeBridge, type NativeFolder, type VoxletNative } from './app/native.ts';
import { menuSender, nativeMenu, watchMenuInputs } from './app/nativeMenu.ts';
import pkg from '../package.json';

/** How often the clock checks for midnight, for "Today" in the list. */
const CLOCK_MS = 30_000;
/** How often a window in front looks for memos added elsewhere (PRD §3.4). */
const REFRESH_MS = 15_000;

const root = document.getElementById('app')!;
makeControlsTabStops();
const native = nativeBridge();

/** Why this page can't record: browsers allow the microphone only on https: or localhost (PRD §5.2). */
function cantRecord(): string | null {
  if (native || globalThis.isSecureContext) return null;
  return 'Recording needs HTTPS. Put the NAS server behind a reverse proxy with a certificate (see docs/guides/nas.md).';
}

async function openStore(app: AppController, store: MemoStore): Promise<void> {
  const library = new Library(store);
  app.attach(library);
  await app.refresh();
}

/**
 * The page the NAS server served: its folder, through the server's API (PRD §19). A server with a token asks for
 * it first, and the browser keeps it; one the server refuses is forgotten, so a reload asks again.
 */
interface NasServer {
  readonly name: string;
  readonly token: string | null;
  /** The server can transcribe (§15). */
  readonly transcribe: boolean;
}

async function nasToken(): Promise<NasServer> {
  const info = await nasInfo();
  const server = { name: info.name, transcribe: info.transcribe };
  if (!info.auth) return { ...server, token: null };
  const kept = savedNasToken();
  if (kept !== null) return { ...server, token: kept };
  const token = await new Promise<string>((resolve) =>
    render(<TokenPrompt name={info.name} onToken={resolve} />, root),
  );
  render(null, root);
  saveNasToken(token);
  return { ...server, token };
}

interface DesktopFolders extends FolderChooser {
  /** Opens the folder used last, or asks for one. */
  start(): Promise<void>;
}

/** The desktop app: a folder on disk the user chose, asked for on first start (PRD §18). */
function desktopFolders(bridge: VoxletNative, app: () => AppController): DesktopFolders {
  const open = async (info: NativeFolder | null) => {
    if (!info) return;
    if (info.missing) {
      app().folderPrompt.value = { missing: info.path };
      return;
    }
    await openStore(app(), new NativeStore(bridge.files, info.name, info.path));
  };
  return {
    start: async () => {
      const info = await bridge.folder.current();
      if (info) await open(info);
      else app().folderPrompt.value = { missing: null };
    },
    choose: async () => open(await bridge.folder.choose()),
    useDefault: async () => open(await bridge.folder.useDefault()),
    defaultParent: bridge.folder.defaultParent ?? 'Documents',
  };
}

/** The microphone and, where the computer has it, the system audio (§5.2, §5.5). */
function desktopRecorder(
  bridge: VoxletNative,
): Pick<ControllerOptions, 'mic' | 'recorder' | 'systemAudioSettings'> {
  const { mic, systemAudio } = bridge;
  const host = namedMicrophones(mic.names, browserRecorderHost());
  if (!systemAudio) return { mic, recorder: new Recorder(host) };
  return {
    mic,
    recorder: new Recorder(desktopRecorderHost(systemAudio, host)),
    systemAudioSettings: systemAudio.openSettings,
  };
}

/** Where whisper runs (§15): the desktop app, or the NAS server; nowhere in a plain browser. */
function transcriber(
  nasStore: NasStore | null,
  nas: NasServer | null,
  app: () => AppController,
): Transcriber | null {
  if (native) {
    return desktopTranscriber(
      native,
      () => {
        const s = app().settings.peek();
        return { whisperCli: s.whisperCli, ffmpeg: s.ffmpeg, model: s.whisperModel };
      },
      Date.now,
    );
  }
  return nasStore && nas ? new NasTranscriber(nasStore, nas.transcribe) : null;
}

function start(nas: NasServer | null): void {
  let app: AppController | null = null;
  const nasStore = nas ? new NasStore(nas.name, nas.token) : null;
  const folders = native
    ? desktopFolders(native, () => app!)
    : nasStore
      ? null
      : browserFolders({
          open: (store) => openStore(app!, store),
          say: (text, options) => app!.say(text, options),
        });
  app = new AppController({
    transcriber: transcriber(nasStore, nas, () => app!),
    localTools: !!native,
    settings: localSettings(),
    version: native?.version ?? pkg.version,
    cantRecord: cantRecord(),
    listInputs: native ? () => namedInputs(native.mic.names) : browserInputs,
    ...(folders ? { folders } : {}),
    ...(native ? desktopRecorder(native) : {}),
    ...(native
      ? {
          syncRemote: (url: string, token: string | null) =>
            new NasStore('NAS', token, new URL(url.endsWith('/') ? url : `${url}/`), bridgeFetch(native)),
        }
      : {}),
  });
  const catalog = buildCommands(app);
  render(<App app={app} catalog={catalog} />, root);
  const shown = app;
  // Answer the window's close before anything else can fail: closing saves a recording first (§5.4).
  native?.onCloseRequested(() => {
    native.closeAnswer('hold');
    shown.recordings.prepareToClose().then(
      (go) => native.closeAnswer(go ? 'close' : 'stay'),
      (e: unknown) => {
        console.error('Couldn’t get ready to close:', e);
        native.closeAnswer('stay');
      },
    );
  });

  // Sleep stops a recording and saves what was captured (§5.4).
  native?.onSuspend(() => void shown.recordings.suspend());

  // The theme lives on <html>, so dialogs and the body follow it too (PRD §21).
  effect(() => {
    const { theme } = shown.settings.value;
    const html = document.documentElement;
    if (theme === 'auto') delete html.dataset.theme;
    else html.dataset.theme = theme;
  });
  effect(() => {
    const state = shown.recorder.state.value;
    const name = shown.library.value?.store.name;
    const recording = state === 'recording' || state === 'paused' ? '● ' : '';
    document.title = `${recording}${name ? `${name} – ` : ''}Voxlet`;
  });

  listenForKeys(window, catalog, () => shown.blocked());
  const opening = folders ? folders.start() : nasStore ? openStore(app, nasStore) : Promise.resolve();
  opening.catch((e: unknown) => {
    console.error(e);
    shown.say(`Couldn’t open the memos: ${e instanceof Error ? e.message : String(e)}`, { tone: 'error' });
  });
  // Memos added by another window, app or sync show up while this window is in front (§3.4).
  every(REFRESH_MS, () => {
    if (document.hasFocus() && !shown.recording.peek()) void shown.refresh();
  });
  addEventListener('focus', () => {
    shown.tick();
    if (!shown.recording.peek()) void shown.refresh();
  });
  every(CLOCK_MS, () => shown.tick());
  if (import.meta.env.DEV) Object.assign(globalThis, { voxlet: { app, catalog } });

  // The browser can't wait for a save while the tab closes, so it asks the user instead (§5.4).
  if (!native)
    addEventListener('beforeunload', (e) => {
      if (shown.recordings.unsafeToClose) e.preventDefault();
    });

  if (native) {
    const html = document.documentElement.classList;
    html.toggle('vx-unified', native.chrome === 'unified');
    native.onFullScreen((full) => html.toggle('vx-fullscreen', full));
    native.onCommand((id) => {
      // Menu accelerators reach the app before the page; in a text field the field keeps its own keys.
      const inText = !!document.activeElement?.closest('input:not([type=range]), textarea, select');
      if (inText && !catalog.get(id)?.global) return;
      catalog.run(id);
    });
    const menu = menuSender((items) => native.setMenu(items));
    addEventListener('focus', () => {
      menu.forget();
      menu.send(nativeMenu(catalog));
    });
    watchMenuInputs(app, () => menu.send(nativeMenu(catalog)));
    menu.send(nativeMenu(catalog));
  }
}

const failed = (e: unknown) => {
  console.error(e);
  root.textContent = `Voxlet couldn't start: ${e instanceof Error ? e.message : String(e)}`;
};
if (!native && servedByNas())
  nasToken().then((nas) => {
    try {
      start(nas);
    } catch (e: unknown) {
      failed(e);
    }
  }, failed);
else
  try {
    start(null);
  } catch (e: unknown) {
    failed(e);
  }
