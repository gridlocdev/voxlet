import { describe, expect, it } from 'vitest';
import { silentRanges } from '../src/index.ts';

const RATE = 8000;
/** `parts` of [seconds, amplitude], one after another. */
function signal(...parts: [number, number][]): Float32Array {
  const out: number[] = [];
  for (const [seconds, amp] of parts)
    for (let i = 0; i < seconds * RATE; i++) out.push(amp * Math.sin((i / RATE) * 2 * Math.PI * 440));
  return Float32Array.from(out);
}

describe('skip silence (PRD §6.4)', () => {
  it('skips a long quiet stretch, keeping 0.2 s at each edge', () => {
    const ranges = silentRanges(signal([1, 0.5], [2, 0.001], [1, 0.5]), RATE);
    expect(ranges).toHaveLength(1);
    expect(ranges[0]!.startMs).toBeCloseTo(1200, -1);
    expect(ranges[0]!.endMs).toBeCloseTo(2800, -1);
  });

  it('keeps pauses of 0.7 s or less, and sound above −45 dBFS', () => {
    expect(silentRanges(signal([1, 0.5], [0.6, 0], [1, 0.5]), RATE)).toEqual([]);
    expect(silentRanges(signal([1, 0.5], [2, 0.01], [1, 0.5]), RATE)).toEqual([]);
  });

  it('finds silence at the start and the end', () => {
    const ranges = silentRanges(signal([1.5, 0], [1, 0.5], [1.5, 0]), RATE);
    expect(ranges.map((r) => Math.round(r.startMs / 100) * 100)).toEqual([200, 2700]);
    expect(Math.round(ranges[1]!.endMs)).toBe(3800);
  });
});
