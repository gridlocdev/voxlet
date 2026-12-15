// What the web app's tests reach. The page itself starts from main.tsx.
export { AppController, type ControllerOptions, type DialogKind } from './app/controller.ts';
export {
  NOTICE_ACTION_MS,
  NOTICE_MS,
  type FolderChooser,
  type FolderPrompt,
  type MicAccess,
  type Notice,
} from './app/host.ts';
export { buildCommands } from './app/commands.ts';
export { menuSender, nativeMenu, watchMenuInputs } from './app/nativeMenu.ts';
export { shortcutGroups, type ShortcutGroup, type ShortcutLine } from './app/shortcuts.ts';
export { peakBars } from './app/waveBars.ts';
export { memoRowId } from './app/rowId.ts';
export type { NativeFolder, VoxletNative } from './app/native.ts';
export { ALL, UNFILED, folderView, type View } from './app/sidebar.ts';
export { NO_TRANSCRIBER } from './app/transcribing.ts';
export { desktopTranscriber } from './app/desktopTranscriber.ts';
export {
  NO_FOLDERS,
  browserFolders,
  type BrowserFolders,
  type BrowserFoldersHost,
} from './app/browserFolders.ts';
export { namedInputs, namedMicrophones } from './app/microphones.ts';
export { desktopRecorderHost } from './app/systemAudio.ts';
export type { SoundStream, SystemAudioAccess } from './app/native.ts';
