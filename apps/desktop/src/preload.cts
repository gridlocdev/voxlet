// Sandboxed preload: CommonJS, and it may only require('electron'), so the channel names from
// bridge.ts are repeated here. Keep them in step. It exposes exactly one object, `voxletNative`.
import type { NativeMenuItem } from './bridge.ts';

const { contextBridge, ipcRenderer } = require('electron') as typeof import('electron');

const arg = (name: string) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? '';
const version = arg('voxlet-version');
const chrome = arg('voxlet-chrome') === 'unified' ? 'unified' : 'native';
const systemAudio = arg('voxlet-system-audio') === '1';
const defaultParent = arg('voxlet-default-parent') === 'icloud' ? 'iCloud Drive' : 'Documents';

contextBridge.exposeInMainWorld('voxletNative', {
  version,
  chrome,
  setMenu: (items: readonly NativeMenuItem[]) => ipcRenderer.send('voxlet:set-menu', items),
  onCommand: (fn: (id: string) => void) => ipcRenderer.on('voxlet:command', (_e, id: string) => fn(id)),
  onCloseRequested: (fn: () => void) => ipcRenderer.on('voxlet:close-requested', () => fn()),
  closeAnswer: (answer: 'hold' | 'close' | 'stay') => ipcRenderer.send('voxlet:close-answer', answer),
  files: {
    list: (dir: string) => ipcRenderer.invoke('voxlet:file', 'list', [dir]),
    read: (path: string) => ipcRenderer.invoke('voxlet:file', 'read', [path]),
    write: (path: string, bytes: Uint8Array, opts: unknown) =>
      ipcRenderer.invoke('voxlet:file', 'write', [path, bytes, opts]),
    move: (from: string, to: string) => ipcRenderer.invoke('voxlet:file', 'move', [from, to]),
    remove: (path: string) => ipcRenderer.invoke('voxlet:file', 'remove', [path]),
    makeDir: (path: string) => ipcRenderer.invoke('voxlet:file', 'makeDir', [path]),
    removeDir: (path: string) => ipcRenderer.invoke('voxlet:file', 'removeDir', [path]),
  },
  folder: {
    current: () => ipcRenderer.invoke('voxlet:folder-current'),
    choose: () => ipcRenderer.invoke('voxlet:folder-choose'),
    useDefault: () => ipcRenderer.invoke('voxlet:folder-use-default'),
    defaultParent,
  },
  onSuspend: (fn: () => void) => ipcRenderer.on('voxlet:suspend', () => fn()),
  onFullScreen: (fn: (full: boolean) => void) =>
    ipcRenderer.on('voxlet:full-screen', (_e, full: boolean) => fn(full)),
  nasFetch: (req: unknown) => ipcRenderer.invoke('voxlet:nas-fetch', req),
  transcribe: {
    check: (settings: unknown) => ipcRenderer.invoke('voxlet:transcribe-check', settings),
    run: (req: unknown) => ipcRenderer.invoke('voxlet:transcribe', req),
    cancel: (job: string) => ipcRenderer.send('voxlet:transcribe-cancel', job),
    onProgress: (fn: (job: string, percent: number) => void) =>
      ipcRenderer.on('voxlet:transcribe-progress', (_e, job: string, percent: number) => fn(job, percent)),
  },
  mic: {
    ask: () => ipcRenderer.invoke('voxlet:mic-ask'),
    openSettings: () => ipcRenderer.send('voxlet:mic-settings'),
  },
  ...(systemAudio
    ? {
        systemAudio: {
          allow: () => ipcRenderer.invoke('voxlet:system-audio-allow'),
          openSettings: () => ipcRenderer.send('voxlet:system-audio-settings'),
        },
      }
    : {}),
});
