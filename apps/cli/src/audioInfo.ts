/**
 * The length of an audio file brought in by `voxlet import` (PRD §3.4), read from its own header: WebM, WAV and
 * MP4/M4A. Other formats get 0, which the app shows as no length until the memo is played.
 */
import { readWebm, webmDurationMs } from '@voxlet/core';

const ascii = (bytes: Uint8Array, at: number, n: number) =>
  String.fromCharCode(...bytes.subarray(at, at + n));

function wavMs(bytes: Uint8Array): number {
  if (ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WAVE') return 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let byteRate = 0;
  for (let at = 12; at + 8 <= bytes.length;) {
    const id = ascii(bytes, at, 4);
    const size = view.getUint32(at + 4, true);
    if (id === 'fmt ' && at + 20 <= bytes.length) byteRate = view.getUint32(at + 16, true);
    if (id === 'data')
      return byteRate ? Math.round((Math.min(size, bytes.length - at - 8) / byteRate) * 1000) : 0;
    at += 8 + size + (size % 2);
  }
  return 0;
}

/** The movie header's duration: `moov` → `mvhd`, version 0 (32-bit) or 1 (64-bit). */
function mp4Ms(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const find = (start: number, end: number, type: string): number | null => {
    for (let at = start; at + 8 <= end;) {
      let size = view.getUint32(at);
      if (size === 1 && at + 16 <= end) size = Number(view.getBigUint64(at + 8));
      if (size === 0) size = end - at;
      if (size < 8) return null;
      if (ascii(bytes, at + 4, 4) === type) return at;
      at += size;
    }
    return null;
  };
  const moov = find(0, bytes.length, 'moov');
  if (moov === null) return 0;
  const mvhd = find(moov + 8, moov + view.getUint32(moov), 'mvhd');
  if (mvhd === null) return 0;
  const v1 = bytes[mvhd + 8] === 1;
  const scaleAt = mvhd + 12 + (v1 ? 16 : 8);
  if (scaleAt + (v1 ? 12 : 8) > bytes.length) return 0;
  const scale = view.getUint32(scaleAt);
  const duration = v1 ? Number(view.getBigUint64(scaleAt + 4)) : view.getUint32(scaleAt + 4);
  return scale ? Math.round((duration / scale) * 1000) : 0;
}

export function audioDurationMs(bytes: Uint8Array, ext: string): number {
  switch (ext) {
    case 'webm': {
      const read = readWebm(bytes);
      return read.ok ? webmDurationMs(read.webm) : 0;
    }
    case 'wav':
      return wavMs(bytes);
    case 'm4a':
    case 'mp4':
      return mp4Ms(bytes);
    default:
      return 0;
  }
}
