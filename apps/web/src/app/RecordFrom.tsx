import { RECORDING_SOURCES, type RecordingSource } from '@voxlet/core';
import { Icon } from '@voxlet/ui';
import { useRef } from 'preact/hooks';
import type { AppController } from './controller.ts';

/** What each source is called in the window (PRD §5.5). */
export const SOURCE_TITLES: Readonly<Record<RecordingSource, string>> = {
  mic: 'Microphone',
  system: 'System Audio',
  both: 'Microphone + System Audio',
};

/**
 * The Record from choice (PRD §5.5), in Settings and beside the record button. Off while recording. `toolbar`
 * styles it like the toolbar's buttons and adds "Record from…" at the top of the list, as there is no label
 * beside it.
 */
export function RecordFromSelect({
  app,
  toolbar = false,
}: {
  readonly app: AppController;
  readonly toolbar?: boolean;
}) {
  // Chosen with the mouse, the toolbar's dropdown lets go of focus, so it doesn't keep a keyboard focus ring.
  const pointer = useRef(false);
  const from = app.settings.value.recordFrom;
  const select = (
    <select
      aria-label={toolbar ? 'Record from' : undefined}
      title={toolbar ? 'Record from…' : undefined}
      value={from}
      disabled={app.recording.value}
      onPointerDown={() => (pointer.current = true)}
      onKeyDown={() => (pointer.current = false)}
      onChange={(e) => {
        const chosen = RECORDING_SOURCES.find((v) => v === e.currentTarget.value);
        if (chosen) app.update({ recordFrom: chosen });
        if (toolbar && pointer.current) e.currentTarget.blur();
      }}
    >
      {toolbar && (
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
  if (!toolbar) return select;
  return (
    <span class="vx-record-from">
      {/* Sizes the dropdown to the chosen source, not the longest one. */}
      <span class="vx-record-from-size" aria-hidden="true">
        {SOURCE_TITLES[from]}
      </span>
      {select}
      <Icon name="chevron-down" />
    </span>
  );
}
