/**
 * Recording what the computer plays (PRD §5.5). The page asks with getDisplayMedia; the main process answers that one
 * request, from our page, with the system audio and nothing else the page keeps. No Electron imports, so the tests
 * run it in Node.
 */

/** System Settings › Privacy & Security › Screen & System Audio Recording. */
export const SYSTEM_AUDIO_PRIVACY_URL =
  'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture';

/**
 * Whether this computer can record system audio: Windows, and macOS 14.2 (Darwin 23.2) or later, which has the
 * system's audio capture. Linux isn't offered yet. A headless run always offers it, with a test tone.
 */
export function systemAudioOffered(platform: string, release: string, headless: boolean): boolean {
  if (headless) return true;
  if (platform === 'win32') return true;
  if (platform !== 'darwin') return false;
  const [major = 0, minor = 0] = release.split('.').map(Number);
  return major > 23 || (major === 23 && minor >= 2);
}

/** How long an allowed request stays open for the page's getDisplayMedia call. */
export const ALLOW_MS = 10_000;

/**
 * One allowed request at a time: the page asks to record system audio (an IPC call), and only the next display
 * media request within ALLOW_MS gets it. Any other request, or a late one, gets nothing.
 */
export class SystemAudioGate {
  #until = 0;

  allow(now: number): void {
    this.#until = now + ALLOW_MS;
  }

  /** True while a request is allowed; doesn't use it up. */
  open(now: number): boolean {
    return now < this.#until;
  }

  /** True when this request may have the system audio; uses up the allowance either way. */
  take(now: number): boolean {
    const ok = this.open(now);
    this.#until = 0;
    return ok;
  }
}

/** What allowing system audio gives the page: go ahead, use a test tone (headless), or refused. */
export type SystemAudioAnswer = 'granted' | 'tone' | 'denied';
