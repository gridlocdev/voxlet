/**
 * Reading and rewriting the WebM audio Voxlet records (PRD §4). Chromium's MediaRecorder writes a live stream:
 * the Segment and its Clusters have unknown sizes, and there is no Duration and no Cues, so players show no
 * length and can't seek. `finishWebm` rewrites the file with known sizes, a Duration, a SeekHead and Cues.
 * The same model gives the lossless trim (§7): blocks are kept or dropped whole.
 */
import {
  Ids,
  SEGMENT_CHILDREN,
  bytesText,
  concat,
  element,
  float64Bytes,
  idBytes,
  readHeader,
  readUint,
  sizeBytes,
  textBytes,
  uintBytes,
} from './ebml.ts';

/** Matroska's default: timecodes in milliseconds. */
const DEFAULT_TIMECODE_SCALE = 1_000_000;
/** An Opus frame's usual length, used for the last block when the blocks don't say. */
const DEFAULT_FRAME_MS = 20;
/** Block timecodes are signed 16-bit offsets from their cluster's. */
const MAX_BLOCK_OFFSET = 32_767;
/** A new cluster every 5 s keeps Cues useful for seeking. */
const CLUSTER_SPAN_MS = 5_000;

/** One block: its element id (SimpleBlock or BlockGroup), its payload, and its time in timecode units. */
export interface WebmBlock {
  readonly id: number;
  /** The SimpleBlock payload (or the Block inside a BlockGroup): track, 16-bit offset, flags, frames. */
  readonly body: Uint8Array;
  readonly time: number;
  readonly track: number;
}

export interface Webm {
  /** The EBML header element, copied as is. */
  readonly header: Uint8Array;
  /** Nanoseconds per timecode unit. */
  readonly timecodeScale: number;
  readonly muxingApp: string;
  readonly writingApp: string;
  /** The Tracks element, copied as is. */
  readonly tracks: Uint8Array;
  /** Every block in file order. */
  readonly blocks: readonly WebmBlock[];
}

export type WebmRead =
  { readonly ok: true; readonly webm: Webm } | { readonly ok: false; readonly reason: string };

/** The track number at the start of a block payload: a vint with its marker removed. */
function blockTrack(body: Uint8Array): { track: number; length: number } | null {
  const first = body[0];
  if (first === undefined) return null;
  for (let len = 1; len <= 8; len++)
    if (first & (0x80 >> (len - 1))) {
      if (body.length < len + 3) return null;
      let track = first & (0xff >> len);
      for (let i = 1; i < len; i++) track = track * 256 + body[i]!;
      return { track, length: len };
    }
  return null;
}

function blockOffset(body: Uint8Array, trackLen: number): number {
  const raw = (body[trackLen]! << 8) | body[trackLen + 1]!;
  return raw >= 0x8000 ? raw - 0x10000 : raw;
}

/** Where an element's payload ends: its size, or for an unknown size the end of `limit`. */
function endOf(h: { dataStart: number; size: number | null }, limit: number): number {
  return h.size === null ? limit : Math.min(h.dataStart + h.size, limit);
}

/**
 * Reads WebM bytes. A file cut short (a crash mid-recording, §5.4) keeps every whole block before the cut.
 * Anything that isn't WebM audio is `ok: false` with a reason.
 */
export function readWebm(bytes: Uint8Array): WebmRead {
  const ebml = readHeader(bytes, 0);
  if (!ebml || ebml.id !== Ids.EBML || ebml.size === null) return { ok: false, reason: 'Not a WebM file.' };
  const header = bytes.slice(0, ebml.dataStart + ebml.size);
  const seg = readHeader(bytes, header.length);
  if (!seg || seg.id !== Ids.Segment) return { ok: false, reason: 'No WebM segment.' };
  const segEnd = endOf(seg, bytes.length);

  let timecodeScale = DEFAULT_TIMECODE_SCALE;
  let muxingApp = '';
  let writingApp = '';
  let tracks: Uint8Array | null = null;
  const blocks: WebmBlock[] = [];

  let pos = seg.dataStart;
  while (pos < segEnd) {
    const h = readHeader(bytes, pos);
    if (!h) break;
    if (h.id === Ids.Cluster) {
      pos = readCluster(bytes, h, segEnd, blocks);
      continue;
    }
    const end = endOf(h, segEnd);
    if (h.size === null || h.dataStart + h.size > segEnd) break;
    if (h.id === Ids.Info) {
      for (let p = h.dataStart; p < end;) {
        const c = readHeader(bytes, p);
        if (!c || c.size === null) break;
        const cEnd = c.dataStart + c.size;
        if (c.id === Ids.TimecodeScale) timecodeScale = readUint(bytes, c.dataStart, c.size) || timecodeScale;
        if (c.id === Ids.MuxingApp) muxingApp = bytesText(bytes.subarray(c.dataStart, cEnd));
        if (c.id === Ids.WritingApp) writingApp = bytesText(bytes.subarray(c.dataStart, cEnd));
        p = cEnd;
      }
    } else if (h.id === Ids.Tracks) tracks = bytes.slice(h.start, end);
    pos = end;
  }
  if (!tracks) return { ok: false, reason: 'The WebM file has no tracks.' };
  return { ok: true, webm: { header, timecodeScale, muxingApp, writingApp, tracks, blocks } };
}

/** Reads one Cluster's blocks into `out`; returns where the next Segment child starts. */
function readCluster(
  bytes: Uint8Array,
  h: { dataStart: number; size: number | null },
  segEnd: number,
  out: WebmBlock[],
): number {
  const end = endOf(h, segEnd);
  let clusterTime = 0;
  let pos = h.dataStart;
  while (pos < end) {
    const c = readHeader(bytes, pos);
    if (!c) return segEnd;
    // In a cluster of unknown size, the next Segment child (another Cluster, Cues) ends this one.
    if (h.size === null && SEGMENT_CHILDREN.has(c.id)) return pos;
    if (c.size === null || c.dataStart + c.size > end) return segEnd;
    const cEnd = c.dataStart + c.size;
    if (c.id === Ids.Timecode) clusterTime = readUint(bytes, c.dataStart, c.size);
    else if (c.id === Ids.SimpleBlock)
      addBlock(Ids.SimpleBlock, bytes.slice(c.dataStart, cEnd), clusterTime, out);
    else if (c.id === Ids.BlockGroup) {
      for (let p = c.dataStart; p < cEnd;) {
        const b = readHeader(bytes, p);
        if (!b || b.size === null) break;
        if (b.id === Ids.Block)
          addBlock(Ids.BlockGroup, bytes.slice(b.dataStart, b.dataStart + b.size), clusterTime, out);
        p = b.dataStart + b.size;
      }
    }
    pos = cEnd;
  }
  return end;
}

function addBlock(id: number, body: Uint8Array, clusterTime: number, out: WebmBlock[]): void {
  const t = blockTrack(body);
  if (!t) return;
  out.push({ id, body, time: clusterTime + blockOffset(body, t.length), track: t.track });
}

/** The audio's length in milliseconds: the last block's end. */
export function webmDurationMs(webm: Webm): number {
  const { blocks, timecodeScale } = webm;
  const last = blocks.at(-1);
  if (!last) return 0;
  const first = blocks[0]!;
  const units = last.time - Math.min(0, first.time) + frameUnits(webm);
  return Math.max(0, (units * timecodeScale) / 1_000_000);
}

/** The usual gap between blocks in timecode units: the length of one block. */
function frameUnits(webm: Webm): number {
  const gaps: number[] = [];
  for (let i = 1; i < webm.blocks.length && gaps.length < 64; i++) {
    const gap = webm.blocks[i]!.time - webm.blocks[i - 1]!.time;
    if (gap > 0) gaps.push(gap);
  }
  if (gaps.length === 0) return (DEFAULT_FRAME_MS * 1_000_000) / webm.timecodeScale;
  gaps.sort((a, b) => a - b);
  return gaps[Math.floor(gaps.length / 2)]!;
}

/** A block payload with its 16-bit offset replaced. */
function withOffset(body: Uint8Array, offset: number): Uint8Array {
  const t = blockTrack(body)!;
  const out = body.slice();
  const raw = offset < 0 ? offset + 0x10000 : offset;
  out[t.length] = raw >> 8;
  out[t.length + 1] = raw & 0xff;
  return out;
}

/** Groups blocks into clusters: a new one every 5 s and whenever an offset wouldn't fit in 16 bits. */
function clusters(webm: Webm): { time: number; blocks: WebmBlock[] }[] {
  const span = Math.min(MAX_BLOCK_OFFSET, Math.round((CLUSTER_SPAN_MS * 1_000_000) / webm.timecodeScale));
  const out: { time: number; blocks: WebmBlock[] }[] = [];
  for (const b of webm.blocks) {
    const current = out.at(-1);
    if (!current || b.time - current.time >= span || b.time < current.time)
      out.push({ time: b.time, blocks: [b] });
    else current.blocks.push(b);
  }
  return out;
}

/** The Seek entries' positions are written 8 bytes wide, so the SeekHead's size never depends on them. */
function seekHead(entries: readonly { id: number; position: number }[]): Uint8Array {
  return element(
    Ids.SeekHead,
    ...entries.map((e) =>
      element(
        Ids.Seek,
        element(Ids.SeekID, idBytes(e.id)),
        element(Ids.SeekPosition, uintBytes(e.position, 8)),
      ),
    ),
  );
}

/**
 * Writes `webm` as a finished file: known sizes, a Duration, a SeekHead pointing at Info, Tracks and Cues, and
 * a Cue for every cluster. Block times below zero are moved up so the file starts at 0.
 */
export function writeWebm(webm: Webm): Uint8Array {
  const durationUnits = (webmDurationMs(webm) * 1_000_000) / webm.timecodeScale;
  const info = element(
    Ids.Info,
    element(Ids.TimecodeScale, uintBytes(webm.timecodeScale)),
    element(Ids.MuxingApp, textBytes(webm.muxingApp || 'Voxlet')),
    element(Ids.WritingApp, textBytes(webm.writingApp || 'Voxlet')),
    element(Ids.Duration, float64Bytes(durationUnits)),
  );
  const placeholder = seekHead([
    { id: Ids.Info, position: 0 },
    { id: Ids.Tracks, position: 0 },
    { id: Ids.Cues, position: 0 },
  ]);
  const infoAt = placeholder.length;
  const tracksAt = infoAt + info.length;
  let at = tracksAt + webm.tracks.length;

  const track = webm.blocks[0]?.track ?? 1;
  const cuePoints: Uint8Array[] = [];
  const clusterBytes: Uint8Array[] = [];
  for (const c of clusters(webm)) {
    const body = c.blocks.map((b) => {
      const block = withOffset(b.body, b.time - c.time);
      return b.id === Ids.SimpleBlock
        ? element(Ids.SimpleBlock, block)
        : element(Ids.BlockGroup, element(Ids.Block, block));
    });
    const cluster = element(Ids.Cluster, element(Ids.Timecode, uintBytes(c.time)), ...body);
    cuePoints.push(
      element(
        Ids.CuePoint,
        element(Ids.CueTime, uintBytes(c.time)),
        element(
          Ids.CueTrackPositions,
          element(Ids.CueTrack, uintBytes(track)),
          element(Ids.CueClusterPosition, uintBytes(at)),
        ),
      ),
    );
    clusterBytes.push(cluster);
    at += cluster.length;
  }
  const cues = element(Ids.Cues, ...cuePoints);
  const head = seekHead([
    { id: Ids.Info, position: infoAt },
    { id: Ids.Tracks, position: tracksAt },
    { id: Ids.Cues, position: at },
  ]);
  const segmentBody = concat([head, info, webm.tracks, ...clusterBytes, cues]);
  return concat([webm.header, idBytes(Ids.Segment), sizeBytes(segmentBody.length, 8), segmentBody]);
}

/** Blocks shifted so the first starts at 0 (Chromium's first block can be at a small offset). */
export function startAtZero(webm: Webm): Webm {
  const first = webm.blocks[0];
  if (!first || first.time === 0) return webm;
  return { ...webm, blocks: webm.blocks.map((b) => ({ ...b, time: b.time - first.time })) };
}

export type WebmFinish =
  | { readonly ok: true; readonly bytes: Uint8Array; readonly durationMs: number }
  | { readonly ok: false; readonly reason: string };

/** A recording made ready to keep (§4): read, start at 0, write with a duration and cues. */
export function finishWebm(bytes: Uint8Array): WebmFinish {
  const read = readWebm(bytes);
  if (!read.ok) return read;
  if (read.webm.blocks.length === 0) return { ok: false, reason: 'The recording has no audio.' };
  const webm = startAtZero(read.webm);
  return { ok: true, bytes: writeWebm(webm), durationMs: Math.round(webmDurationMs(webm)) };
}
