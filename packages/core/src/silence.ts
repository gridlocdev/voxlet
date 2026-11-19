/**
 * Skip Silence (PRD §6.4): the stretches of a memo quiet enough, for long enough, to jump over while playing.
 */

export interface TimeRange {
  readonly startMs: number;
  readonly endMs: number;
}

export interface SilenceOptions {
  /** Quieter than this counts as silence (dBFS). */
  readonly thresholdDb?: number;
  /** Silences shorter than this are kept. */
  readonly minMs?: number;
  /** Kept at each edge of a skipped silence, so speech isn't clipped. */
  readonly edgeMs?: number;
}

/** Each 10 ms window's loudest sample decides whether it is quiet. */
const WINDOW_MS = 10;

/** The parts to skip: quieter than −45 dBFS for over 0.7 s, less 0.2 s at each edge (§6.4). */
export function silentRanges(
  samples: Float32Array,
  sampleRate: number,
  { thresholdDb = -45, minMs = 700, edgeMs = 200 }: SilenceOptions = {},
): TimeRange[] {
  const limit = 10 ** (thresholdDb / 20);
  const size = Math.max(1, Math.round((sampleRate * WINDOW_MS) / 1000));
  const out: TimeRange[] = [];
  let quietFrom: number | null = null;
  const close = (endWindow: number) => {
    if (quietFrom === null) return;
    const startMs = quietFrom * WINDOW_MS;
    const endMs = Math.min(endWindow * WINDOW_MS, (samples.length / sampleRate) * 1000);
    if (endMs - startMs > minMs) out.push({ startMs: startMs + edgeMs, endMs: endMs - edgeMs });
    quietFrom = null;
  };
  const windows = Math.ceil(samples.length / size);
  for (let w = 0; w < windows; w++) {
    let peak = 0;
    for (let i = w * size, end = Math.min(samples.length, i + size); i < end; i++) {
      const v = Math.abs(samples[i]!);
      if (v > peak) peak = v;
    }
    if (peak < limit) quietFrom ??= w;
    else close(w);
  }
  close(windows);
  return out;
}
