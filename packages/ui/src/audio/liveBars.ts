/**
 * The live waveform of a recording in progress (PRD §5.1): the loudest level in each tenth of a second of recorded
 * time, the last `count` of them. Its size is fixed, however long the recording runs.
 */
export const LIVE_BAR_MS = 100;

export class LiveBars {
  readonly #count: number;
  #bars: number[] = [];
  /** The recorded time the open bar ends at. */
  #until = LIVE_BAR_MS;
  #peak = 0;

  constructor(count: number) {
    this.#count = count;
  }

  /** Hears the level at a moment of recorded time; returns the bars when one closes, else null. */
  hear(elapsedMs: number, level: number): readonly number[] | null {
    if (elapsedMs < this.#until) {
      this.#peak = Math.max(this.#peak, level);
      return null;
    }
    this.#bars.push(this.#peak);
    if (this.#bars.length > this.#count) this.#bars.splice(0, this.#bars.length - this.#count);
    this.#until = (Math.floor(elapsedMs / LIVE_BAR_MS) + 1) * LIVE_BAR_MS;
    this.#peak = level;
    return [...this.#bars];
  }
}
