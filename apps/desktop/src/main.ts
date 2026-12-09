/**
 * Voxlet desktop (PRD §18): one window running the web build from app://voxlet/. The page reaches the
 * main process only through the preload's `voxletNative`.
 */
// First, so a headless run exits on a crash instead of showing Electron's error dialog.
import './crashGuard.ts';
import {
  app,
  BrowserWindow,
  desktopCapturer,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  net,
  powerMonitor,
  protocol,
  screen,
  session,
  shell,
  systemPreferences,
} from 'electron';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { release, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Channels, type NativeMenuItem } from './bridge.ts';
import { CloseHandshake, isCloseAnswer, reloadAfterCrash } from './closing.ts';
import { Folders } from './folders.ts';
import {
  HEADLESS_PREFIX,
  HeadlessLog,
  PID_FILE,
  headlessPaths,
  isHeadless,
  staleProfiles,
} from './headless.ts';
import { editMenuTemplate, toTemplate, withStandardMenus } from './menu.ts';
import { nasFetch } from './nas.ts';
import { Transcriptions, transcribeProblem, whisperSettings } from './transcribe.ts';
import { appFile, dataPaths, defaultParent, isAppUrl } from './paths.ts';
import { MIC_PRIVACY_URL, allowPermission, isOurs, micDecision, type MicStatus } from './permissions.ts';
import {
  SYSTEM_AUDIO_PRIVACY_URL,
  SystemAudioGate,
  systemAudioOffered,
  type SystemAudioAnswer,
} from './systemAudio.ts';
import { loadSavedWindow, placeWindow, saveWindow, type SavedWindow } from './windowState.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.join(here, 'web');
/** How long a closing window waits for the page to save a recording in progress (PRD §5.4). */
const CLOSE_WAIT_MS = 15_000;
const MIN_SIZE = { width: 640, height: 440 };
/**
 * macOS: a unified title bar. The page's toolbar row is the title bar, and the centre of the traffic
 * lights lines up with its buttons (PRD §6.1).
 */
const unified = process.platform === 'darwin';
/**
 * `--headless` or VOXLET_HEADLESS=1 (automated checks): render offscreen and put nothing on the screen or the
 * speakers. Native prompts are recorded on `globalThis.voxletHeadless` instead of shown.
 */
const headless = isHeadless(process.argv, process.env);
const headlessLog = headless ? new HeadlessLog() : null;
if (headless) {
  app.dock?.hide();
  (globalThis as { voxletHeadless?: HeadlessLog }).voxletHeadless = headlessLog!;
}
/** Whether Voxlet offers recording the system audio here (PRD §5.5). */
const systemAudio = systemAudioOffered(process.platform, release(), headless);
// macOS hands Chromium the system's audio capture for screen sharing only when asked to.
if (systemAudio && !headless && process.platform === 'darwin')
  app.commandLine.appendSwitch('enable-features', 'MacCatapLoopbackAudioForScreenShare');
const systemAudioGate = new SystemAudioGate();

/** Whether a process is still running. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Removes the throwaway profiles that ended runs left behind. */
function sweepProfiles(): void {
  const profiles = readdirSync(tmpdir())
    .filter((name) => name.startsWith(HEADLESS_PREFIX))
    .map((name) => {
      let pid: number | null = null;
      try {
        pid = Number(readFileSync(path.join(tmpdir(), name, PID_FILE), 'utf8')) || null;
      } catch (e) {
        console.warn(`Couldn’t read the owner of ${name}:`, e);
      }
      return { name, pid };
    });
  for (const name of staleProfiles(profiles, alive))
    rmSync(path.join(tmpdir(), name), { recursive: true, force: true });
}

/** A throwaway profile, marked with this run's process id so a later run can sweep it. */
function makeProfile(): string {
  sweepProfiles();
  const dir = mkdtempSync(path.join(tmpdir(), HEADLESS_PREFIX));
  writeFileSync(path.join(dir, PID_FILE), String(process.pid));
  return dir;
}

const paths = headless
  ? headlessPaths(dataPaths(process.env), makeProfile)
  : { ...dataPaths(process.env), temp: null };
// Most of a throwaway profile goes when the run ends; the next headless run sweeps the rest.
if (paths.temp) {
  const temp = paths.temp;
  app.on('will-quit', () => {
    for (const name of readdirSync(temp))
      if (name !== PID_FILE) rmSync(path.join(temp, name), { recursive: true, force: true });
  });
}
if (paths.userData) app.setPath('userData', paths.userData);
if (paths.documents) app.setPath('documents', paths.documents);
/** Where Use iCloud Drive/Voxlet or Use Documents/Voxlet makes the folder (PRD §18). Checks always get Documents. */
const defaultHome = defaultParent({
  platform: process.platform,
  home: app.getPath('home'),
  documents: app.getPath('documents'),
  overridden: paths.documents !== null,
  exists: (dir) => statSync(dir, { throwIfNoEntry: false })?.isDirectory() ?? false,
});
const windowFile = path.join(app.getPath('userData'), 'window-state.json');
/** VOXLET_FOLDER opens that folder for this run without remembering it (automated checks). */
const folders = new Folders(
  path.join(app.getPath('userData'), 'folder.json'),
  process.env.VOXLET_FOLDER || null,
);
const transcriptions = new Transcriptions();

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

let win: BrowserWindow | null = null;
let lastWindow: SavedWindow | null = null;
let quitting = false;

/** Only our own page may use the bridge. */
function trusted(e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean {
  return isAppUrl(e.senderFrame?.url);
}

function rememberWindow(w: BrowserWindow): void {
  if (headless || w.isDestroyed() || w.isMinimized()) return;
  const b = w.getNormalBounds();
  lastWindow = { ...b, maximized: w.isMaximized() };
  void saveWindow(windowFile, lastWindow).catch((e: unknown) =>
    console.warn('Could not remember the window position:', e),
  );
}

function createWindow(): BrowserWindow {
  const fallback = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const placed = placeWindow(
    headless ? null : lastWindow,
    screen.getAllDisplays().map((d) => d.workArea),
    { ...fallback, width: Math.min(1100, fallback.width), height: Math.min(760, fallback.height) },
    MIN_SIZE,
  );
  const w = new BrowserWindow({
    x: placed.x,
    y: placed.y,
    width: placed.width,
    height: placed.height,
    minWidth: MIN_SIZE.width,
    minHeight: MIN_SIZE.height,
    title: 'Voxlet',
    ...(unified ? { titleBarStyle: 'hidden' as const, trafficLightPosition: { x: 18, y: 20 } } : {}),
    ...(process.platform === 'darwin' ? {} : { icon: path.join(here, '..', 'build', 'icon.png') }),
    show: false,
    // The page's window grey (--vx-window), so a slow first paint doesn't flash.
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#232325' : '#f3f3f4',
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      offscreen: headless,
      additionalArguments: [
        `--voxlet-version=${app.getVersion()}`,
        `--voxlet-chrome=${unified ? 'unified' : 'native'}`,
        `--voxlet-system-audio=${systemAudio ? '1' : '0'}`,
        `--voxlet-default-parent=${defaultHome.label === 'iCloud Drive' ? 'icloud' : 'documents'}`,
      ],
    },
  });
  if (headless) w.webContents.setAudioMuted(true);
  else
    w.once('ready-to-show', () => {
      if (placed.maximized) w.maximize();
      w.show();
    });
  let placeTimer: NodeJS.Timeout | null = null;
  const placeChanged = () => {
    if (placeTimer) clearTimeout(placeTimer);
    placeTimer = setTimeout(() => rememberWindow(w), 500);
  };
  for (const ev of ['move', 'resize', 'maximize', 'unmaximize'] as const) w.on(ev as 'move', placeChanged);

  // Closing asks the page first, so a recording is saved, or kept open when it couldn't be (closing.ts).
  let closeTimer: NodeJS.Timeout | null = null;
  const closing: CloseHandshake = new CloseHandshake({
    ask: () => w.webContents.send(Channels.closeRequested),
    startTimer: () => {
      closeTimer = setTimeout(() => closing.timedOut(), CLOSE_WAIT_MS);
    },
    stopTimer: () => {
      if (closeTimer) clearTimeout(closeTimer);
      closeTimer = null;
    },
    close: () => {
      if (!w.isDestroyed()) w.close();
    },
    cancelQuit: () => {
      quitting = false;
    },
  });
  w.on('close', (e) => {
    rememberWindow(w);
    if (!closing.onClose()) e.preventDefault();
  });
  w.webContents.ipc.on(Channels.closeAnswer, (e, answer: unknown) => {
    if (trusted(e) && isCloseAnswer(answer)) closing.answer(answer);
  });
  // A crashed page reloads, unless it keeps crashing; a recording in it is lost, but the window still works.
  const crashes: number[] = [];
  w.webContents.on('render-process-gone', (_e, details) => {
    if (closing.pageGone(quitting) || details.reason === 'clean-exit') return;
    const now = Date.now();
    if (reloadAfterCrash(crashes, now)) {
      crashes.push(now);
      w.webContents.reload();
    } else console.error('The window keeps crashing:', details.reason);
  });
  w.on('closed', () => {
    if (placeTimer) clearTimeout(placeTimer);
    if (win === w) win = null;
  });

  // In full screen the traffic lights hide, so the page drops the room it keeps for them.
  w.on('enter-full-screen', () => w.webContents.send(Channels.fullScreen, true));
  w.on('leave-full-screen', () => w.webContents.send(Channels.fullScreen, false));
  // Electron shows no menu of its own on right-click; text gets the edit menu, the page does the rest.
  w.webContents.on('context-menu', (_e, params) => {
    const template = editMenuTemplate(params, {
      replace: (word) => w.webContents.replaceMisspelling(word),
      learn: (word) => w.webContents.session.addWordToSpellCheckerDictionary(word),
    });
    if (!template) return;
    if (headlessLog)
      headlessLog.note('context-menu', template.map((t) => t.label ?? t.role ?? '-').join(', '));
    else Menu.buildFromTemplate(template).popup({ window: w });
  });

  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?|mailto):/i.test(url)) openExternal(url);
    return { action: 'deny' };
  });
  w.webContents.on('will-navigate', (e, url) => {
    if (!isAppUrl(url)) e.preventDefault();
  });
  void w.loadURL('app://voxlet/index.html');
  return w;
}

/** Brings the window forward, making one if it was closed (macOS keeps running with none). */
function showWindow(): void {
  if (!win) {
    win = createWindow();
    return;
  }
  if (win.isMinimized()) win.restore();
  if (!headless) win.show();
  win.focus();
}

/** Opens a link or a System Settings pane in another app; headless, only records it. */
function openExternal(url: string): void {
  if (headlessLog) headlessLog.note('open-external', url);
  else void shell.openExternal(url);
}

/** Asks macOS for the microphone the first time; true when Voxlet may record (PRD §5.2). Headless, never asks. */
async function askForMic(): Promise<boolean> {
  if (headlessLog) {
    headlessLog.note('microphone-prompt', 'refused without asking');
    return false;
  }
  const status =
    process.platform === 'darwin'
      ? (systemPreferences.getMediaAccessStatus('microphone') as MicStatus)
      : 'granted';
  const decision = micDecision(process.platform, status);
  if (decision === 'ask') return systemPreferences.askForMediaAccess('microphone');
  return decision === 'granted';
}

/**
 * Lets the page's next getDisplayMedia call have the system audio (PRD §5.5). macOS asks the user itself the first
 * time, and a refusal shows as that call failing. Headless, nothing is asked and the page records a test tone.
 */
function allowSystemAudio(): SystemAudioAnswer {
  if (!systemAudio) return 'denied';
  if (headlessLog) {
    headlessLog.note('system-audio-prompt', headlessLog.refuseSystemAudio ? 'refused' : 'test tone');
    return headlessLog.refuseSystemAudio ? 'denied' : 'tone';
  }
  systemAudioGate.allow(Date.now());
  return 'granted';
}

function registerIpc(): void {
  ipcMain.on(Channels.setMenu, (e, items: readonly NativeMenuItem[]) => {
    if (!trusted(e) || !Array.isArray(items)) return;
    const send = (id: string) => win?.webContents.send(Channels.command, id);
    const template = withStandardMenus(toTemplate(items, send), process.platform, !app.isPackaged);
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  });
  ipcMain.handle(Channels.file, (e, op: unknown, args: unknown) =>
    trusted(e) ? folders.call(op, args) : { ok: false, code: 'failed', message: 'Not allowed.' },
  );
  ipcMain.handle(Channels.folderCurrent, (e) => (trusted(e) ? folders.current() : null));
  // Both answer the folder now open, or null when the user cancelled.
  ipcMain.handle(Channels.folderChoose, async (e) => {
    if (!trusted(e) || !win) return null;
    if (headlessLog) {
      headlessLog.note('folder-dialog', 'Open Memo Folder');
      return headlessLog.chooseFolder ? folders.open(headlessLog.chooseFolder) : null;
    }
    const picked = await dialog.showOpenDialog(win, {
      title: 'Open Memo Folder',
      buttonLabel: 'Open',
      properties: ['openDirectory', 'createDirectory'],
    });
    const folder = picked.canceled ? undefined : picked.filePaths[0];
    return folder ? folders.open(folder) : null;
  });
  ipcMain.handle(Channels.nasFetch, (e, req: unknown) =>
    trusted(e) ? nasFetch(req) : Promise.reject(new Error('Not allowed.')),
  );
  ipcMain.handle(Channels.transcribeCheck, (e, settings: unknown) =>
    trusted(e) ? transcribeProblem(whisperSettings(settings)) : 'Not allowed.',
  );
  ipcMain.handle(Channels.transcribe, (e, req: unknown) =>
    trusted(e)
      ? transcriptions.run(
          req,
          (rel) => folders.resolve(rel),
          (job, percent) => e.sender.send(Channels.transcribeProgress, job, percent),
        )
      : Promise.reject(new Error('Not allowed.')),
  );
  ipcMain.on(Channels.transcribeCancel, (e, job: unknown) => {
    if (trusted(e)) transcriptions.cancel(job);
  });
  ipcMain.handle(Channels.micAsk, (e) => (trusted(e) ? askForMic() : false));
  ipcMain.handle(Channels.systemAudioAllow, (e) => (trusted(e) ? allowSystemAudio() : 'denied'));
  ipcMain.on(Channels.systemAudioSettings, (e) => {
    if (trusted(e) && process.platform === 'darwin') openExternal(SYSTEM_AUDIO_PRIVACY_URL);
  });
  ipcMain.on(Channels.micSettings, (e) => {
    if (trusted(e) && process.platform === 'darwin') openExternal(MIC_PRIVACY_URL);
  });
  ipcMain.handle(Channels.folderUseDefault, (e) =>
    trusted(e) ? folders.open(path.join(defaultHome.path, 'Voxlet')) : null,
  );
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => showWindow());
  app.on('before-quit', () => {
    quitting = true;
  });
  // A whisper-cli left running would keep working for minutes after the app is gone.
  app.on('will-quit', () => transcriptions.stopAll());
  void app.whenReady().then(async () => {
    protocol.handle('app', (req) => {
      const file = appFile(webRoot, new URL(req.url).pathname);
      return file ? net.fetch(pathToFileURL(file).toString()) : new Response('Forbidden', { status: 403 });
    });
    // Only our page may use the microphone, and nothing may use the camera (PRD §5.2).
    const ses = session.defaultSession;
    ses.setPermissionRequestHandler((wc, permission, done, details) => {
      const url = details.requestingUrl ?? wc.getURL();
      if (permission === 'display-capture') {
        done(isOurs(url) && systemAudioGate.open(Date.now()));
        return;
      }
      const media = 'mediaTypes' in details ? details.mediaTypes : undefined;
      done(allowPermission(permission, url, media));
    });
    ses.setPermissionCheckHandler((_wc, permission, origin) => allowPermission(permission, origin));
    // System audio (PRD §5.5): only the request the page was just allowed gets it, as the audio of the whole
    // screen. The page stops the video track at once; nothing of the screen is recorded.
    ses.setDisplayMediaRequestHandler((request, answer) => {
      if (!isOurs(request.securityOrigin) || !systemAudioGate.take(Date.now())) {
        answer({});
        return;
      }
      desktopCapturer.getSources({ types: ['screen'] }).then(
        (sources) => (sources[0] ? answer({ video: sources[0], audio: 'loopback' }) : answer({})),
        (e: unknown) => {
          console.error('Couldn’t list the screens for system audio:', e);
          answer({});
        },
      );
    });
    await folders.start();
    registerIpc();
    lastWindow = await loadSavedWindow(windowFile);
    win = createWindow();
    app.on('activate', showWindow);
    // Sleep stops a recording and saves what was captured (PRD §5.4).
    powerMonitor.on('suspend', () => win?.webContents.send(Channels.suspend));
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' || quitting || headless) app.quit();
  });
}
