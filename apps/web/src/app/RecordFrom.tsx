import { RECORDING_SOURCES, type RecordingSource } from '@voxlet/core';
import type { AppController } from './controller.ts';

/** What each source is called in the window (PRD §5.5). */
export const SOURCE_TITLES: Readonly<Record<RecordingSource, string>> = {
  mic: 'Microphone',
  system: 'System Audio',
  both: 'Microphone + System Audio',
};

/**
 * The Record from choice (PRD §5.5), in Settings and beside the record button. Off while recording. `header`
 * adds "Record from…" at the top of the list, for the toolbar, where there is no label beside it.
 */
export function RecordFromSelect({
  app,
  header = false,
  class: className,
}: {
  readonly app: AppController;
  readonly header?: boolean;
  readonly class?: string;
}) {
  return (
    <select
      class={className}
      aria-label={header ? 'Record from' : undefined}
      title={header ? 'Record from…' : undefined}
      value={app.settings.value.recordFrom}
      disabled={app.recording.value}
      onChange={(e) => {
        const from = RECORDING_SOURCES.find((v) => v === e.currentTarget.value);
        if (from) app.update({ recordFrom: from });
      }}
    >
      {header && (
        <option value="" disabled>
          Record from…
        </option>
      )}
      {RECORDING_SOURCES.map((s) => (
        <option key={s} value={s}>
          {SOURCE_TITLES[s]}
        </option>
      ))}
    </select>
  );
}
