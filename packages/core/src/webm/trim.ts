/**
 * Lossless trim (PRD §7): keeps the blocks that start inside the range, moves them to start at 0 and writes the
 * file again with its duration and cues. Opus frames decode on their own, so nothing is re-encoded; the cut
 * falls on a frame (20 ms).
 */
import { PEAK_COUNT, fromBase64, toBase64 } from '../peaks.ts';
import type { LocalStamp } from '../names.ts';
import { readWebm, webmDurationMs, writeWebm } from './webm.ts';

/** A trim shorter than this can't be saved (§7). */
export const TRIM_MIN_MS = 500;

export type TrimResult =
  | { readonly ok: true; readonly bytes: Uint8Array; readonly durationMs: number }
  | { readonly ok: false; readonly reason: string };

/** The audio from `startMs` up to `endMs`. */
export function trimWebm(bytes: Uint8Array, startMs: number, endMs: number): TrimResult {
  if (!(endMs - startMs >= TRIM_MIN_MS)) return { ok: false, reason: 'Keep at least half a second.' };
  const read = readWebm(bytes);
  if (!read.ok) return { ok: false, reason: 'Trim works on WebM memos.' };
  const { webm } = read;
  const unit = webm.timecodeScale / 1_000_000;
  const first = webm.blocks[0]?.time ?? 0;
  const kept = webm.blocks.filter((b) => {
    const ms = (b.time - first) * unit;
    return ms >= startMs - 0.5 && ms < endMs - 0.5;
  });
  if (kept.length === 0) return { ok: false, reason: 'There is no audio in that range.' };
  const base = kept[0]!.time;
  const trimmed = { ...webm, blocks: kept.map((b) => ({ ...b, time: b.time - base })) };
  return { ok: true, bytes: writeWebm(trimmed), durationMs: Math.round(webmDurationMs(trimmed)) };
}

/** The stored peaks (§3.2) of the part kept, spread back over PEAK_COUNT levels. */
export function trimPeaks(peaks: string, durationMs: number, startMs: number, endMs: number): string {
  let levels: Uint8Array;
  try {
    levels = fromBase64(peaks);
  } catch {
    return '';
  }
  if (levels.length === 0 || durationMs <= 0) return '';
  const from = (Math.max(0, startMs) / durationMs) * levels.length;
  const to = (Math.min(durationMs, endMs) / durationMs) * levels.length;
  if (to <= from) return '';
  const out = new Uint8Array(PEAK_COUNT);
  for (let i = 0; i < PEAK_COUNT; i++) {
    const a = Math.floor(from + ((to - from) * i) / PEAK_COUNT);
    const b = Math.max(a + 1, Math.floor(from + ((to - from) * (i + 1)) / PEAK_COUNT));
    let peak = 0;
    for (let j = a; j < b && j < levels.length; j++) peak = Math.max(peak, levels[j]!);
    out[i] = peak;
  }
  return toBase64(out);
}

/** The trashed audio's base name: `<base> (before trim 2026-11-19-143205)` (§7). */
export function beforeTrimBase(base: string, stamp: LocalStamp, seconds: number): string {
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  const when = `${pad(stamp.year, 4)}-${pad(stamp.month)}-${pad(stamp.day)}-${pad(stamp.hour)}${pad(stamp.minute)}${pad(seconds)}`;
  return `${base} (before trim ${when})`;
}
