/**
 * Which page requests Electron grants (PRD §5.2). Our own page may use the microphone; nothing else gets
 * anything, and no page gets the camera.
 */
import { isAppUrl } from './paths.ts';

/** System Settings › Privacy & Security › Microphone. */
export const MIC_PRIVACY_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone';

/** Electron's permission names that open the microphone. */
const MIC_PERMISSIONS = new Set(['media', 'audioCapture']);

/** Our page, given as an origin (`app://voxlet`) or a full URL. */
export function isOurs(origin: string | undefined): boolean {
  return origin === 'app://voxlet' || isAppUrl(origin);
}

/**
 * Whether to grant `permission` to the page at `origin`. `mediaTypes` comes with a 'media' request; a request
 * that names video, or none at all, is refused.
 */
export function allowPermission(
  permission: string,
  origin: string | undefined,
  mediaTypes?: readonly string[],
): boolean {
  if (!MIC_PERMISSIONS.has(permission) || !isOurs(origin)) return false;
  if (permission === 'media' && mediaTypes !== undefined)
    return mediaTypes.length > 0 && mediaTypes.every((t) => t === 'audio');
  return true;
}

/** macOS's answer for the microphone, as `systemPreferences.getMediaAccessStatus` gives it. */
export type MicStatus = 'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown';

/** What asking for the microphone does: ask macOS (first time), answer at once, or refuse. */
export function micDecision(platform: string, status: MicStatus): 'ask' | 'granted' | 'denied' {
  if (platform !== 'darwin') return 'granted';
  if (status === 'granted') return 'granted';
  if (status === 'not-determined') return 'ask';
  return 'denied';
}
