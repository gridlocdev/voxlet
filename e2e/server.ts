// Where the scenarios and the driver find the app: the built web client served by Vite's preview server.
// The browser build keeps memos in the browser's private folder, so each test starts from an empty one.
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { toneWav } from './audio.ts';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
/**
 * A port no other app's checks use, so two apps' checks can run at once (Cellestra uses 8791, Puffinote 8793,
 * Daybird 8795, Taskite 8797). An app that shares one stops the other's server or fails with EADDRINUSE.
 */
export const PORT = 8813;
export const BASE_URL = `http://127.0.0.1:${PORT}`;
/** The NAS server the NAS scenarios start, one port up. */
export const NAS_PORT = PORT + 1;
/** The page's clock in every scenario and in the driver, so "Today" and the fixtures' dates never move. */
export const NOW = new Date('2026-11-17T14:00:00Z');

export const SERVER_COMMAND = `pnpm --filter @voxlet/web exec vite preview --host 127.0.0.1 --port ${PORT} --strictPort`;

/** What the fake microphone hears: a generated tone, written where Chromium can read it. */
export const MIC_FILE = `${ROOT}.e2e-results/mic.wav`;

export function writeMicFile(): string {
  mkdirSync(`${ROOT}.e2e-results`, { recursive: true });
  writeFileSync(MIC_FILE, toneWav(30));
  return MIC_FILE;
}

/** Chromium with a fake microphone playing MIC_FILE, and no permission prompt. Never the real microphone. */
export function fakeMicArgs(file: string): string[] {
  return [
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    `--use-file-for-fake-audio-capture=${file}`,
  ];
}
