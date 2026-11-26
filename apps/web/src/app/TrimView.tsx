import { TRIM_MIN_MS, formatDuration, type Memo } from '@voxlet/core';
import type { AppController } from './controller.ts';
import type { TrimRange } from './edits.ts';
import { focusList } from './listFocus.ts';
import { Waveform } from './Waveform.tsx';

/**
 * The trim view over the player (PRD §7): the waveform with a start and an end handle, playable between them.
 * Trim saves, Cancel (or Escape) leaves.
 */
/** The start handle takes the keyboard when the view opens. */
function focusOnce(el: HTMLInputElement | null): void {
  if (el && !el.dataset['focused']) {
    el.dataset['focused'] = '1';
    el.focus();
  }
}

/** The keyboard goes back to the memo list when the view closes. */
const toList = (): void => void focusList();

export function TrimView({
  app,
  memo,
  range,
}: {
  readonly app: AppController;
  readonly memo: Memo;
  readonly range: TrimRange;
}) {
  const { startMs, endMs, durationMs } = range;
  const position = app.player.positionMs.value;
  const edges = (edge: 'start' | 'end', value: number, label: string) => (
    <input
      type="range"
      class={`vx-trim-handle vx-trim-${edge}`}
      min={0}
      max={Math.round(durationMs)}
      step={20}
      value={Math.round(value)}
      ref={edge === 'start' ? focusOnce : null}
      aria-label={label}
      aria-valuetext={formatDuration(value)}
      onInput={(e) => app.edits.setTrim(edge, Number(e.currentTarget.value))}
    />
  );
  const kept = endMs - startMs;
  return (
    <section
      class="vx-player vx-trim"
      aria-label="Trim"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        app.edits.cancelTrim();
        toList();
      }}
    >
      <h2 class="vx-player-title">Trim “{memo.title}”</h2>
      <div class="vx-scrubber vx-trim-area">
        <Waveform
          peaks={memo.meta?.peaks ?? ''}
          bars={120}
          progress={durationMs ? position / durationMs : 0}
        />
        <div
          class="vx-trim-out vx-trim-out-start"
          style={{ width: `${(startMs / durationMs) * 100}%` }}
          aria-hidden="true"
        />
        <div
          class="vx-trim-out vx-trim-out-end"
          style={{ width: `${(1 - endMs / durationMs) * 100}%` }}
          aria-hidden="true"
        />
        {edges('start', startMs, 'Start')}
        {edges('end', endMs, 'End')}
      </div>
      <div class="vx-player-row">
        <span class="vx-time">
          {formatDuration(startMs)} – {formatDuration(endMs)} ({formatDuration(kept)} kept)
        </span>
        <span class="vx-trim-actions">
          <button
            type="button"
            class="vx-button"
            onClick={() => {
              app.edits.cancelTrim();
              toList();
            }}
          >
            Cancel
          </button>
          <button
            type="button"
            class="vx-button vx-button-primary"
            disabled={kept < TRIM_MIN_MS}
            onClick={() => {
              void app.edits.saveTrim();
              toList();
            }}
          >
            Trim
          </button>
        </span>
      </div>
    </section>
  );
}
