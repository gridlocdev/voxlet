import { formatDuration, formatListDate, type Memo } from '@voxlet/core';
import type { AppController } from './controller.ts';
import { MEMO_DRAG } from './SidebarPane.tsx';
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

/** Double-clicking a title edits it (§8.1); elsewhere on the row it plays. */
function startRename(e: MouseEvent, app: AppController, key: string): void {
  e.stopPropagation();
  void app.select(key).then(() => app.edits.startRename());
}

/** The title edited in place (§8.1): Enter saves, Escape cancels, leaving the field saves too. */
function TitleField({ app, title }: { readonly app: AppController; readonly title: string }) {
  let done = false;
  const finish = (value: string | null) => {
    if (done) return;
    done = true;
    if (value === null) app.edits.cancelRename();
    else void app.edits.finishRename(value);
    document.querySelector<HTMLElement>('.vx-memos')?.focus();
  };
  return (
    <input
      class="vx-memo-rename"
      type="text"
      aria-label="Title"
      maxLength={200}
      value={title}
      ref={(el) => {
        if (el && document.activeElement !== el) {
          el.focus();
          el.select();
        }
      }}
      onClick={(e) => e.stopPropagation()}
      onDblClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.isComposing) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          finish(e.currentTarget.value);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          finish(null);
        }
      }}
      onBlur={(e) => finish(e.currentTarget.value)}
    />
  );
}

/** What an empty list says: still reading, nothing matches the search, or nothing here yet. */
function emptyText(app: AppController): string {
  if (!app.library.value?.loaded.value) return 'Reading the folder…';
  const query = app.sidebar.query.value.trim();
  if (query) return `No recordings match “${query}”.`;
  if (app.sidebar.view.value.kind !== 'all') return 'No recordings here. Press ⌘N to record one into it.';
  return 'No recordings. Press ⌘N to record.';
}

/** The memo list (PRD §6.2): newest first, one focus stop, the selection moved by ↑ and ↓. */
export function MemoList({ app }: { readonly app: AppController }) {
  const memos = app.sidebar.visible.value;
  const selected = app.selected.value;
  const renaming = app.edits.renaming.value;
  const now = new Date(app.now.value);
  if (!app.library.value) return <main class="vx-list vx-list-empty" />;
  if (memos.length === 0)
    return (
      <main class="vx-list vx-list-empty">
        <p>{emptyText(app)}</p>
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
              draggable={m.status === 'ok' && m.key !== renaming}
              onDragStart={(e) => e.dataTransfer?.setData(MEMO_DRAG, m.key)}
            >
              <div class="vx-memo-text">
                {m.key === renaming ? (
                  <TitleField app={app} title={m.title} />
                ) : (
                  <span class="vx-memo-title" onDblClick={(e) => startRename(e, app, m.key)}>
                    {m.title}
                  </span>
                )}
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
