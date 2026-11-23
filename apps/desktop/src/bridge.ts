/**
 * The channels between the main process and the preload. The sandboxed preload can't import this file,
 * so it repeats the names: keep the two in step.
 */
export const Channels = {
  setMenu: 'voxlet:set-menu',
  closeAnswer: 'voxlet:close-answer',
  command: 'voxlet:command',
  closeRequested: 'voxlet:close-requested',
  fullScreen: 'voxlet:full-screen',
  suspend: 'voxlet:suspend',
  file: 'voxlet:file',
  folderCurrent: 'voxlet:folder-current',
  folderChoose: 'voxlet:folder-choose',
  folderUseDefault: 'voxlet:folder-use-default',
  micAsk: 'voxlet:mic-ask',
  micSettings: 'voxlet:mic-settings',
  systemAudioAllow: 'voxlet:system-audio-allow',
  systemAudioSettings: 'voxlet:system-audio-settings',
  nasFetch: 'voxlet:nas-fetch',
  transcribe: 'voxlet:transcribe',
  transcribeCheck: 'voxlet:transcribe-check',
  transcribeCancel: 'voxlet:transcribe-cancel',
  transcribeProgress: 'voxlet:transcribe-progress',
} as const;

/** One item of the menu bar the page sends, as `NativeMenuItem` in @voxlet/ui. */
export interface NativeMenuItem {
  readonly type?: 'separator' | 'checkbox';
  readonly role?: string;
  readonly label?: string;
  readonly command?: string;
  readonly accelerator?: string;
  readonly enabled?: boolean;
  readonly checked?: boolean;
  readonly submenu?: readonly NativeMenuItem[];
}
