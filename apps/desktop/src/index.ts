// The desktop app's pure parts, for its tests. Electron starts from main.ts.
export { Channels, type NativeMenuItem } from './bridge.ts';
export { editMenuTemplate, toTemplate, withStandardMenus, type EditMenuParams } from './menu.ts';
export {
  appFile,
  dataPaths,
  defaultParent,
  iCloudDrive,
  isAppUrl,
  type DataPaths,
  type DefaultParent,
} from './paths.ts';
export {
  loadSavedWindow,
  parseSavedWindow,
  placeWindow,
  saveWindow,
  type SavedWindow,
} from './windowState.ts';
export { Folders, loadFolderChoice, saveFolderChoice, type FolderInfo } from './folders.ts';
export { MIC_PRIVACY_URL, allowPermission, isOurs, micDecision, type MicStatus } from './permissions.ts';
export {
  ALLOW_MS,
  SYSTEM_AUDIO_PRIVACY_URL,
  SystemAudioGate,
  systemAudioOffered,
  type SystemAudioAnswer,
} from './systemAudio.ts';
export {
  HEADLESS_PREFIX,
  HeadlessLog,
  PID_FILE,
  headlessPaths,
  isHeadless,
  staleProfiles,
  type Suppressed,
  type SuppressedKind,
} from './headless.ts';
export {
  CRASH_RELOADS,
  CloseHandshake,
  isCloseAnswer,
  reloadAfterCrash,
  type CloseActions,
  type CloseAnswer,
} from './closing.ts';
export { nasRequest, type NasReply, type NasRequest } from './nas.ts';
export { transcribeRequest, whisperSettings, type TranscribeRequest } from './transcribe.ts';
export { exitOnCrash, type GuardedProcess } from './crashGuard.ts';
