/**
 * Waveform peaks (PRD §3.2): 400 levels, one byte each, kept base64 in the metadata so the list draws a memo's
 * waveform without decoding its audio.
 */

export const PEAK_COUNT = 400;
/** The quietest level drawn, in dBFS: anything below shows as silence. */
const FLOOR_DB = -60;

/** Peak levels of `samples` (−1…1) in `count` equal parts, each mapped from −60…0 dBFS to 0…255. */
export function computePeaks(samples: Float32Array, count = PEAK_COUNT): Uint8Array {
  const out = new Uint8Array(count);
  if (samples.length === 0) return out;
  for (let i = 0; i < count; i++) {
    const from = Math.floor((i * samples.length) / count);
    const to = Math.max(from + 1, Math.floor(((i + 1) * samples.length) / count));
    let peak = 0;
    for (let j = from; j < to && j < samples.length; j++) {
      const v = Math.abs(samples[j]!);
      if (v > peak) peak = v;
    }
    out[i] = levelByte(peak);
  }
  return out;
}

/** A linear amplitude (0…1) as a 0…255 level on the −60…0 dB scale. */
export function levelByte(amplitude: number): number {
  if (amplitude <= 0) return 0;
  const db = 20 * Math.log10(Math.min(1, amplitude));
  return Math.round(Math.max(0, Math.min(1, (db - FLOOR_DB) / -FLOOR_DB)) * 255);
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function toBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    const n = (a << 16) | ((b ?? 0) << 8) | (c ?? 0);
    out += ALPHABET[(n >> 18) & 63]! + ALPHABET[(n >> 12) & 63]!;
    out += b === undefined ? '=' : ALPHABET[(n >> 6) & 63]!;
    out += c === undefined ? '=' : ALPHABET[n & 63]!;
  }
  return out;
}

/** Decodes base64; characters outside the alphabet are skipped, so a damaged value gives fewer bytes, not a throw. */
export function fromBase64(text: string): Uint8Array {
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of text) {
    const v = ALPHABET.indexOf(ch);
    if (v < 0) continue;
    value = (value << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >> bits) & 0xff);
    }
  }
  return Uint8Array.from(out);
}
