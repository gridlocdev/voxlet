/**
 * Headless runs (automated checks): nothing may appear on the owner's screen. No window, Dock icon, sound,
 * system dialog, popup menu, permission prompt or other app. What would have appeared is recorded here instead, and
 * tests read it from the main process's `globalThis.voxletHeadless`. No Electron imports, so the tests run it in Node.
 */
import path from 'node:path';
import type { DataPaths } from './paths.ts';

/** `--headless` on the command line, or VOXLET_HEADLESS=1. */
export function isHeadless(argv: readonly string[], env: NodeJS.ProcessEnv): boolean {
  return argv.includes('--headless') || env.VOXLET_HEADLESS === '1';
}

/**
 * Headless, the app's own files go to a throwaway folder unless the run names one, and the Documents folder it
 * offers is inside that folder, so a check never writes into the owner's Documents or iCloud Drive.
 */
export function headlessPaths(
  paths: DataPaths,
  makeTemp: () => string,
): DataPaths & { readonly temp: string | null } {
  const temp = paths.userData ? null : makeTemp();
  const userData = paths.userData ?? temp!;
  return { ...paths, userData, documents: paths.documents ?? path.join(userData, 'Documents'), temp };
}

export type SuppressedKind =
  'folder-dialog' | 'context-menu' | 'open-external' | 'microphone-prompt' | 'system-audio-prompt';

export interface Suppressed {
  readonly kind: SuppressedKind;
  readonly detail: string;
}

/** The stand-in for every native prompt in a headless run. */
export class HeadlessLog {
  readonly suppressed: Suppressed[] = [];
  /** The folder the next Open Memo Folder dialog answers; null answers as if cancelled. Tests set it. */
  chooseFolder: string | null = null;
  /** Whether asking for system audio is refused, as if the system said no. Tests set it. */
  refuseSystemAudio = false;

  note(kind: SuppressedKind, detail: string): void {
    this.suppressed.push({ kind, detail });
  }
}

/** Throwaway profiles are named with this, in the system's temp folder. */
export const HEADLESS_PREFIX = 'voxlet-headless-';
/** The run that owns a throwaway profile writes its process id here. */
export const PID_FILE = 'voxlet-headless.pid';

/**
 * The throwaway profiles whose run has ended. Chromium writes a few files while it shuts down, after the app's last
 * chance to delete them, so the next headless run sweeps them. A profile with no process id is still being made.
 */
export function staleProfiles(
  profiles: readonly { readonly name: string; readonly pid: number | null }[],
  alive: (pid: number) => boolean,
): string[] {
  return profiles
    .filter((p) => p.name.startsWith(HEADLESS_PREFIX) && p.pid !== null && !alive(p.pid))
    .map((p) => p.name);
}
