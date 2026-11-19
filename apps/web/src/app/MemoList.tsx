import { formatDuration, formatListDate, type Memo } from '@voxlet/core';
import type { AppController } from './controller.ts';
import { Waveform } from './Waveform.tsx';

const PROBLEMS: Readonly<Record<Memo['status'], string | null>> = {
  ok: null,
  'no-metadata': null,
  'audio-missing': 'Audio missing',
  unreadable: 'Details unreadable',
  newer: 'Made by a newer Voxlet',
};

/** Keeps the selected row on screen as ↑ and ↓ move it: Preact calls this when the row becomes the selected one. */
function reveal(row: HTMLElement | null): void {
  row?.scrollIntoView({ block: 'nearest' });
}

/** The memo list (PRD §6.2): newest first, one focus stop, the selection moved by ↑ and ↓. */
export function MemoList({ app }: { readonly app: AppController }) {
  const memos = app.memos.value;
  const selected = app.selected.value;
  const now = new Date(app.now.value);
  if (!app.library.value) return <main class="vx-list vx-list-empty" />;
  if (memos.length === 0)
    return (
      <main class="vx-list vx-list-empty">
        <p>{app.library.value.loaded.value ? 'No recordings. Press ⌘N to record.' : 'Reading the folder…'}</p>
      </main>
    );
  return (
    <main class="vx-list">
      <div
        role="listbox"
        tabIndex={0}
        aria-label="Recordings"
        aria-activedescendant={selected ? `vx-memo-${selected}` : undefined}
        class="vx-memos"
      >
        {memos.map((m) => {
          const problem = PROBLEMS[m.status];
          return (
            <div
              key={m.key}
              id={`vx-memo-${m.key}`}
              role="option"
              aria-selected={m.key === selected}
              ref={m.key === selected ? reveal : null}
              class="vx-memo"
              onClick={() => void app.select(m.key)}
              onDblClick={() => void app.playPause()}
            >
              <div class="vx-memo-text">
                <span class="vx-memo-title">{m.title}</span>
                <span class="vx-memo-meta">
                  <span>{formatListDate(new Date(m.created), now, app.locale, app.timeZone)}</span>
                  {m.folder && <span class="vx-memo-folder">{m.folder}</span>}
                  {problem && <span class="vx-memo-problem">{problem}</span>}
                </span>
              </div>
              <Waveform peaks={m.meta?.peaks ?? ''} bars={40} class="vx-memo-wave" />
              <span class="vx-memo-duration">{m.durationMs > 0 ? formatDuration(m.durationMs) : ''}</span>
            </div>
          );
        })}
      </div>
    </main>
  );
}
