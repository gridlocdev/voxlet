/** What the desktop app's preload script puts on `window.voxletNative` (PRD §18). */
import type { NativeFiles, NativeMenuItem } from '@voxlet/ui';

/** The memo folder the desktop app has open. `missing`: the one chosen last time is gone. */
export interface NativeFolder {
  readonly path: string;
  readonly name: string;
  readonly missing: boolean;
}

export interface VoxletNative {
  readonly version: string;
  /** 'unified': the window has no title bar and the page draws the toolbar row in its place (macOS). */
  readonly chrome: 'unified' | 'native';
  /** Replaces the menu bar. */
  setMenu(items: readonly NativeMenuItem[]): void;
  /** A menu bar item was chosen. */
  onCommand(fn: (id: string) => void): void;
  /**
   * The window wants to close. Answer 'hold' while saving, then 'close', or 'stay' to keep it open. Without an
   * answer it closes after a while.
   */
  onCloseRequested(fn: () => void): void;
  closeAnswer(answer: 'hold' | 'close' | 'stay'): void;
  /** The open memo folder's files (PRD §3). */
  readonly files: NativeFiles;
  readonly folder: {
    /** The folder open now, the missing one, or null on first start. */
    current(): Promise<NativeFolder | null>;
    /** Asks for a folder; null when the user cancelled. */
    choose(): Promise<NativeFolder | null>;
    /** Opens Documents/Voxlet, making it. */
    useDefault(): Promise<NativeFolder | null>;
  };
  /** The computer is going to sleep. */
  onSuspend(fn: () => void): void;
  /** The window entered or left full screen. */
  onFullScreen(fn: (full: boolean) => void): void;
  /** The system's microphone permission (PRD §5.2). */
  readonly mic: {
    /** Asks macOS the first time; true when Voxlet may record. */
    ask(): Promise<boolean>;
    /** Opens System Settings at Privacy & Security › Microphone. */
    openSettings(): void;
  };
}

export function nativeBridge(): VoxletNative | null {
  return (globalThis as { voxletNative?: VoxletNative }).voxletNative ?? null;
}
