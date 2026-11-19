/**
 * Builds WebM the way Chromium's MediaRecorder writes it: a Segment and Clusters of unknown size, no Duration,
 * no Cues. The frames are made-up bytes; the container is what's under test.
 */
import { EbmlIds as Ids, ebmlElement as element, uintBytes } from '../../src/index.ts';

const UNKNOWN_SIZE = Uint8Array.from([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);

function idBytes(id: number): Uint8Array {
  const out: number[] = [];
  for (let v = id; v > 0; v = Math.floor(v / 256)) out.unshift(v % 256);
  return Uint8Array.from(out);
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const text = (s: string) => new TextEncoder().encode(s);

export interface LiveOptions {
  /** Number of 20 ms frames. */
  readonly frames: number;
  /** Frames per cluster (Chromium starts one about every 5 s, or sooner). */
  readonly perCluster?: number;
  /** Where the first block starts, in ms. */
  readonly startMs?: number;
}

/** A SimpleBlock payload: track 1, a 16-bit offset, keyframe flag, then `size` bytes of frame `n`. */
export function simpleBlock(offset: number, n: number, size = 40): Uint8Array {
  const body = new Uint8Array(4 + size);
  body[0] = 0x81;
  const raw = offset < 0 ? offset + 0x10000 : offset;
  body[1] = raw >> 8;
  body[2] = raw & 0xff;
  body[3] = 0x80;
  body.fill(n & 0xff, 4);
  return body;
}

export function liveWebm({ frames, perCluster = 250, startMs = 0 }: LiveOptions): Uint8Array {
  const header = element(
    Ids.EBML,
    element(0x4286, uintBytes(1)),
    element(0x4282, text('webm')),
    element(0x4287, uintBytes(4)),
    element(0x4285, uintBytes(2)),
  );
  const info = element(
    Ids.Info,
    element(Ids.TimecodeScale, uintBytes(1_000_000)),
    element(Ids.MuxingApp, text('Chrome')),
    element(Ids.WritingApp, text('Chrome')),
  );
  const tracks = element(
    Ids.Tracks,
    element(0xae, element(0xd7, uintBytes(1)), element(0x86, text('A_OPUS')), element(0x83, uintBytes(2))),
  );
  const clusters: Uint8Array[] = [];
  for (let first = 0; first < frames; first += perCluster) {
    const clusterTime = startMs + first * 20;
    const blocks: Uint8Array[] = [];
    for (let i = first; i < Math.min(frames, first + perCluster); i++)
      blocks.push(element(Ids.SimpleBlock, simpleBlock(startMs + i * 20 - clusterTime, i)));
    clusters.push(
      concat([idBytes(Ids.Cluster), UNKNOWN_SIZE, element(Ids.Timecode, uintBytes(clusterTime)), ...blocks]),
    );
  }
  return concat([header, idBytes(Ids.Segment), UNKNOWN_SIZE, info, tracks, ...clusters]);
}
