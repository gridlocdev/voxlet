/**
 * The EBML pieces WebM is made of: variable-length integers, element headers and the few value types Voxlet
 * writes. Pure byte arithmetic, so it runs the same in the browser, Node and tests.
 */

export const Ids = {
  EBML: 0x1a45dfa3,
  Segment: 0x18538067,
  SeekHead: 0x114d9b74,
  Seek: 0x4dbb,
  SeekID: 0x53ab,
  SeekPosition: 0x53ac,
  Info: 0x1549a966,
  TimecodeScale: 0x2ad7b1,
  Duration: 0x4489,
  MuxingApp: 0x4d80,
  WritingApp: 0x5741,
  Tracks: 0x1654ae6b,
  Cluster: 0x1f43b675,
  Timecode: 0xe7,
  SimpleBlock: 0xa3,
  BlockGroup: 0xa0,
  Block: 0xa1,
  Cues: 0x1c53bb6b,
  CuePoint: 0xbb,
  CueTime: 0xb3,
  CueTrackPositions: 0xb7,
  CueTrack: 0xf7,
  CueClusterPosition: 0xf1,
  Void: 0xec,
  Tags: 0x1254c367,
  Chapters: 0x1043a770,
  Attachments: 0x1941a469,
} as const;

/** Elements that sit directly in the Segment: one of these ends a Cluster of unknown size. */
export const SEGMENT_CHILDREN: ReadonlySet<number> = new Set([
  Ids.SeekHead,
  Ids.Info,
  Ids.Tracks,
  Ids.Cluster,
  Ids.Cues,
  Ids.Tags,
  Ids.Chapters,
  Ids.Attachments,
]);

export interface ElementHeader {
  readonly id: number;
  /** The payload's length, or null for "unknown size" (live streams, MediaRecorder). */
  readonly size: number | null;
  /** Where the header starts. */
  readonly start: number;
  /** Where the payload starts. */
  readonly dataStart: number;
}

/** The length of the vint starting with `first`, 1 to 8, or 0 when the byte can't start one. */
function vintLength(first: number): number {
  for (let len = 1; len <= 8; len++) if (first & (0x80 >> (len - 1))) return len;
  return 0;
}

/** Reads an element header at `pos`, or null when the bytes end first or aren't EBML. */
export function readHeader(bytes: Uint8Array, pos: number): ElementHeader | null {
  if (pos >= bytes.length) return null;
  const idLen = vintLength(bytes[pos]!);
  if (idLen === 0 || idLen > 4 || pos + idLen > bytes.length) return null;
  let id = 0;
  for (let i = 0; i < idLen; i++) id = id * 256 + bytes[pos + i]!;
  const sizePos = pos + idLen;
  if (sizePos >= bytes.length) return null;
  const sizeLen = vintLength(bytes[sizePos]!);
  if (sizeLen === 0 || sizePos + sizeLen > bytes.length) return null;
  let size = bytes[sizePos]! & (0xff >> sizeLen);
  let allOnes = size === 0xff >> sizeLen;
  for (let i = 1; i < sizeLen; i++) {
    const b = bytes[sizePos + i]!;
    size = size * 256 + b;
    if (b !== 0xff) allOnes = false;
  }
  return { id, size: allOnes ? null : size, start: pos, dataStart: sizePos + sizeLen };
}

/** An unsigned big-endian integer from `len` bytes. */
export function readUint(bytes: Uint8Array, pos: number, len: number): number {
  let n = 0;
  for (let i = 0; i < len; i++) n = n * 256 + bytes[pos + i]!;
  return n;
}

/** The element id's bytes: its marker bit is part of the id, so it's written as is. */
export function idBytes(id: number): Uint8Array {
  const out: number[] = [];
  for (let v = id; v > 0; v = Math.floor(v / 256)) out.unshift(v % 256);
  return Uint8Array.from(out);
}

/** A size vint, in the fewest bytes that hold it (or exactly `width` bytes). */
export function sizeBytes(size: number, width?: number): Uint8Array {
  let len = width ?? 1;
  // 2^(7·len) − 1 is reserved for "unknown size", so a size must be below it.
  while (width === undefined && size >= 2 ** (7 * len) - 1) len++;
  if (len > 8 || size >= 2 ** (7 * len) - 1) throw new RangeError(`EBML size ${size} doesn't fit.`);
  const out = new Uint8Array(len);
  let v = size;
  for (let i = len - 1; i >= 0; i--) {
    out[i] = v % 256;
    v = Math.floor(v / 256);
  }
  out[0]! |= 0x80 >> (len - 1);
  return out;
}

export function concat(parts: readonly Uint8Array[]): Uint8Array {
  let length = 0;
  for (const p of parts) length += p.length;
  const out = new Uint8Array(length);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** A whole element: id, size, payload. */
export function element(id: number, ...payload: readonly Uint8Array[]): Uint8Array {
  const body = concat(payload);
  return concat([idBytes(id), sizeBytes(body.length), body]);
}

/** An unsigned integer payload, in the fewest bytes (or exactly `width`). */
export function uintBytes(n: number, width?: number): Uint8Array {
  const out: number[] = [];
  for (let v = Math.max(0, Math.floor(n)); v > 0; v = Math.floor(v / 256)) out.unshift(v % 256);
  if (out.length === 0) out.push(0);
  while (width !== undefined && out.length < width) out.unshift(0);
  return Uint8Array.from(out);
}

export function float64Bytes(x: number): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setFloat64(0, x);
  return out;
}

/** An EBML string element's bytes. Matroska's string elements are ASCII; anything else becomes `?`. */
export function textBytes(text: string): Uint8Array {
  return Uint8Array.from(text, (c) => {
    const code = c.charCodeAt(0);
    return code < 0x80 ? code : 0x3f;
  });
}

/** An EBML string element's text, up to the first zero byte (strings may be zero-padded). */
export function bytesText(bytes: Uint8Array): string {
  let text = '';
  for (const b of bytes) {
    if (b === 0) break;
    text += String.fromCharCode(b);
  }
  return text;
}
