import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { EbmlIds, finishWebm, readEbmlHeader, readWebm, webmDurationMs, writeWebm } from '../src/index.ts';
import { liveWebm } from './support/liveWebm.ts';

function has(tool: string): boolean {
  try {
    execFileSync(tool, ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
const ffmpeg = has('ffmpeg') && has('ffprobe');

/** The ids directly inside the Segment, in order. */
function segmentChildren(bytes: Uint8Array): number[] {
  const ebml = readEbmlHeader(bytes, 0)!;
  const seg = readEbmlHeader(bytes, ebml.dataStart + ebml.size!)!;
  expect(seg.size).not.toBeNull();
  const ids: number[] = [];
  for (let p = seg.dataStart; p < seg.dataStart + seg.size!;) {
    const h = readEbmlHeader(bytes, p)!;
    ids.push(h.id);
    p = h.dataStart + h.size!;
  }
  return ids;
}

describe('readWebm (PRD §4)', () => {
  it('reads every block of a live MediaRecorder-style file', () => {
    const read = readWebm(liveWebm({ frames: 600, perCluster: 250 }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.webm.blocks).toHaveLength(600);
    expect(read.webm.blocks.map((b) => b.time).slice(248, 253)).toEqual([4960, 4980, 5000, 5020, 5040]);
    expect(read.webm.muxingApp).toBe('Chrome');
    expect(webmDurationMs(read.webm)).toBe(12_000);
  });

  it('keeps the whole blocks of a file cut short (§5.4)', () => {
    const whole = liveWebm({ frames: 100 });
    const read = readWebm(whole.subarray(0, whole.length - 10));
    expect(read.ok && read.webm.blocks.length).toBe(99);
  });

  it('refuses what isn’t WebM', () => {
    expect(readWebm(new TextEncoder().encode('hello'))).toEqual({ ok: false, reason: 'Not a WebM file.' });
    expect(readWebm(new Uint8Array())).toMatchObject({ ok: false });
  });
});

describe('finishWebm (PRD §4)', () => {
  it('writes known sizes, a duration, a seek head and cues', () => {
    const done = finishWebm(liveWebm({ frames: 1000 }));
    expect(done.ok).toBe(true);
    if (!done.ok) return;
    expect(done.durationMs).toBe(20_000);
    const ids = segmentChildren(done.bytes);
    expect(ids[0]).toBe(EbmlIds.SeekHead);
    expect(ids[1]).toBe(EbmlIds.Info);
    expect(ids[2]).toBe(EbmlIds.Tracks);
    expect(ids.filter((id) => id === EbmlIds.Cluster)).toHaveLength(4);
    expect(ids.at(-1)).toBe(EbmlIds.Cues);
  });

  it('reads back the same blocks it wrote, and writing again changes nothing', () => {
    const first = finishWebm(liveWebm({ frames: 777, perCluster: 100 }));
    if (!first.ok) throw new Error(first.reason);
    const again = readWebm(first.bytes);
    if (!again.ok) throw new Error(again.reason);
    expect(again.webm.blocks).toHaveLength(777);
    expect(again.webm.blocks.map((b) => b.body[4])).toEqual(Array.from({ length: 777 }, (_, i) => i & 0xff));
    expect(writeWebm(again.webm)).toEqual(first.bytes);
  });

  it('moves a recording that starts late to start at 0', () => {
    const done = finishWebm(liveWebm({ frames: 50, startMs: 60 }));
    if (!done.ok) throw new Error(done.reason);
    const read = readWebm(done.bytes);
    expect(read.ok && read.webm.blocks[0]!.time).toBe(0);
    expect(done.durationMs).toBe(1000);
  });

  it('says so when there is no audio', () => {
    expect(finishWebm(liveWebm({ frames: 0 }))).toEqual({ ok: false, reason: 'The recording has no audio.' });
  });

  it.skipIf(!ffmpeg)('gives a file ffmpeg reads, with the right duration (real Opus)', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'voxlet-webm-'));
    try {
      const src = path.join(dir, 'tone.webm');
      // A 3.2 s tone, Opus in WebM, written as a live stream like MediaRecorder's.
      execFileSync('ffmpeg', [
        ...['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3.2:sample_rate=48000'],
        ...['-c:a', 'libopus', '-b:a', '48k', '-ac', '1', '-live', '1', '-cluster_time_limit', '1000', src],
      ]);
      const done = finishWebm(new Uint8Array(readFileSync(src)));
      if (!done.ok) throw new Error(done.reason);
      expect(done.durationMs).toBeGreaterThan(3150);
      expect(done.durationMs).toBeLessThan(3300);
      const out = path.join(dir, 'fixed.webm');
      writeFileSync(out, done.bytes);
      const probed = execFileSync('ffprobe', [
        ...['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', out],
      ]).toString();
      expect(Number(probed) * 1000).toBeCloseTo(done.durationMs, -2);
      // Decodes start to end without errors.
      execFileSync('ffmpeg', ['-v', 'error', '-xerror', '-i', out, '-f', 'null', '-']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
