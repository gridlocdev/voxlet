/** Waveform bars from a memo's stored peaks (PRD §3.2, §6.2). */
import { fromBase64 } from '@voxlet/core';

/**
 * `count` bar heights, 0 to 1, from base64 peaks: each bar is the loudest peak it covers. Empty or unreadable
 * peaks give no bars, and the window draws a flat line.
 */
export function peakBars(peaks: string, count: number): number[] {
  let bytes: Uint8Array;
  try {
    bytes = fromBase64(peaks);
  } catch {
    return [];
  }
  if (bytes.length === 0 || count <= 0) return [];
  const bars: number[] = [];
  for (let i = 0; i < count; i++) {
    const from = Math.floor((i * bytes.length) / count);
    const to = Math.max(from + 1, Math.floor(((i + 1) * bytes.length) / count));
    let peak = 0;
    for (let j = from; j < to && j < bytes.length; j++) peak = Math.max(peak, bytes[j]!);
    bars.push(peak / 255);
  }
  return bars;
}
