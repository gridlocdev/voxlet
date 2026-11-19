import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PEAK_COUNT,
  TRIM_MIN_MS,
  beforeTrimBase,
  finishWebm,
  fromBase64,
  readWebm,
  toBase64,
  trimPeaks,
  trimWebm,
} from '../src/index.ts';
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

/** 10 s of 20 ms frames, finished as Voxlet saves it. */
function tenSeconds(): Uint8Array {
  const done = finishWebm(liveWebm({ frames: 500, perCluster: 250 }));
  if (!done.ok) throw new Error(done.reason);
  return done.bytes;
}

describe('trimWebm (PRD §7)', () => {
  it('keeps the frames in the range, starting at 0, with the new duration', () => {
    const source = tenSeconds();
    const before = readWebm(source);
    const t = trimWebm(source, 2000, 4500);
    if (!t.ok || !before.ok) throw new Error('not trimmed');
    expect(t.durationMs).toBe(2500);
    const after = readWebm(t.bytes);
    if (!after.ok) throw new Error(after.reason);
    expect(after.webm.blocks).toHaveLength(125);
    expect(after.webm.blocks[0]!.time).toBe(0);
    expect(after.webm.blocks.at(-1)!.time).toBe(2480);
    // The frames themselves are the same bytes: nothing re-encoded.
    const frame = (b: Uint8Array) => b.slice(4);
    expect(frame(after.webm.blocks[0]!.body)).toEqual(frame(before.webm.blocks[100]!.body));
  });

  it('refuses a range under half a second, a range with no audio, and other formats', () => {
    const source = tenSeconds();
    expect(trimWebm(source, 1000, 1000 + TRIM_MIN_MS - 1)).toMatchObject({ ok: false });
    expect(trimWebm(source, 20_000, 30_000)).toEqual({
      ok: false,
      reason: 'There is no audio in that range.',
    });
    expect(trimWebm(new Uint8Array([1, 2, 3]), 0, 1000)).toEqual({
      ok: false,
      reason: 'Trim works on WebM memos.',
    });
  });

  it.skipIf(!ffmpeg)('gives a file ffmpeg decodes, with the trimmed duration (real Opus)', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'voxlet-trim-'));
    try {
      const src = path.join(dir, 'tone.webm');
      execFileSync('ffmpeg', [
        ...['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=5:sample_rate=48000'],
        ...['-c:a', 'libopus', '-b:a', '48k', '-ac', '1', '-live', '1', '-cluster_time_limit', '1000', src],
      ]);
      const done = finishWebm(new Uint8Array(readFileSync(src)));
      if (!done.ok) throw new Error(done.reason);
      const t = trimWebm(done.bytes, 1000, 3000);
      if (!t.ok) throw new Error(t.reason);
      const out = path.join(dir, 'trimmed.webm');
      writeFileSync(out, t.bytes);
      const probed = execFileSync('ffprobe', [
        ...['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', out],
      ]).toString();
      expect(Number(probed) * 1000).toBeCloseTo(2000, -2);
      execFileSync('ffmpeg', ['-v', 'error', '-xerror', '-i', out, '-f', 'null', '-']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('trimPeaks', () => {
  it('stretches the kept part of the waveform over all the levels', () => {
    const levels = Uint8Array.from({ length: PEAK_COUNT }, (_, i) => (i < 200 ? 10 : 200));
    const out = fromBase64(trimPeaks(toBase64(levels), 10_000, 5000, 10_000));
    expect(out).toHaveLength(PEAK_COUNT);
    expect(out.every((v) => v === 200)).toBe(true);
    expect(trimPeaks('', 10_000, 0, 5000)).toBe('');
  });
});

it('names the trashed audio after the time of the trim', () => {
  expect(
    beforeTrimBase('2026-11-19 1432 Idea', { year: 2026, month: 11, day: 19, hour: 15, minute: 4 }, 7),
  ).toBe('2026-11-19 1432 Idea (before trim 2026-11-19-150407)');
});
