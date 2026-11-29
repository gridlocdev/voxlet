import { formatDuration } from '@voxlet/core';
import { Icon, SPEEDS, type CommandCatalog, type Speed } from '@voxlet/ui';
import type { AppController } from './controller.ts';
import { tip } from './Toolbar.tsx';
import { Transcript } from './Transcript.tsx';
import { TrimView } from './TrimView.tsx';
import { Waveform } from './Waveform.tsx';

/** The player for the selected memo (PRD §6.3): play, ±15 s, the scrubber over the waveform, times and speed. */
export function PlayerBar({
  app,
  catalog,
}: {
  readonly app: AppController;
  readonly catalog: CommandCatalog;
}) {
  const memo = app.selectedMemo.value;
  const player = app.player;
  const loaded = !!player.current.value;
  if (!memo) return <section class="vx-player vx-player-empty" aria-label="Player" />;
  const trim = app.edits.trim.value;
  if (trim && trim.key === memo.key) return <TrimView app={app} memo={memo} range={trim} />;
  const duration = player.durationMs.value || memo.durationMs;
  const position = player.positionMs.value;
  const playing = player.playing.value;
  const speed = app.settings.value.speed;
  return (
    <section class="vx-player" aria-label="Player">
      <h2 class="vx-player-title">{memo.title}</h2>
      <div class="vx-scrubber">
        <Waveform peaks={memo.meta?.peaks ?? ''} bars={120} progress={duration ? position / duration : 0} />
        <input
          type="range"
          min={0}
          max={Math.max(1, Math.round(duration))}
          step={100}
          value={Math.round(position)}
          disabled={!loaded}
          aria-label="Position"
          aria-valuetext={`${formatDuration(position)} of ${formatDuration(duration)}`}
          onInput={(e) => player.seek(Number(e.currentTarget.value))}
        />
      </div>
      <div class="vx-player-row">
        <span class="vx-time">{formatDuration(position)}</span>
        <div class="vx-player-buttons">
          <button
            type="button"
            class="vx-icon-button"
            aria-label="Back 15 Seconds"
            title={tip(catalog, 'playback.back')}
            disabled={!loaded}
            onClick={() => catalog.run('playback.back')}
          >
            <Icon name="back" />
          </button>
          <button
            type="button"
            class="vx-icon-button vx-play"
            aria-label={playing ? 'Pause' : 'Play'}
            title={tip(catalog, 'playback.toggle', playing ? 'Pause' : 'Play')}
            disabled={!memo.audioPath}
            onClick={() => catalog.run('playback.toggle')}
          >
            <Icon name={playing ? 'pause' : 'play'} />
          </button>
          <button
            type="button"
            class="vx-icon-button"
            aria-label="Forward 15 Seconds"
            title={tip(catalog, 'playback.forward')}
            disabled={!loaded}
            onClick={() => catalog.run('playback.forward')}
          >
            <Icon name="forward" />
          </button>
        </div>
        <span class="vx-time vx-time-left">−{formatDuration(Math.max(0, duration - position))}</span>
        <button
          type="button"
          class="vx-text-toggle"
          aria-pressed={app.settings.value.skipSilence}
          title={tip(catalog, 'playback.skipSilence')}
          onClick={() => catalog.run('playback.skipSilence')}
        >
          Skip Silence
        </button>
        <select
          class="vx-speed"
          aria-label="Speed"
          value={String(speed)}
          onChange={(e) => {
            const next = Number(e.currentTarget.value) as Speed;
            app.update({ speed: next });
            player.setSpeed(next);
          }}
        >
          {SPEEDS.map((s) => (
            <option key={s} value={String(s)}>
              {s}×
            </option>
          ))}
        </select>
      </div>
      {player.error.value && (
        <p class="vx-player-error" role="alert">
          {player.error.value}
        </p>
      )}
      <Transcript app={app} memo={memo} />
    </section>
  );
}
