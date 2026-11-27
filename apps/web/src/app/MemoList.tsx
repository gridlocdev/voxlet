import { formatDuration, formatListDate, type Memo } from '@voxlet/core';
import { useState } from 'preact/hooks';
import { LIVE_BARS, PopupMenu, followFocus, type CommandCatalog } from '@voxlet/ui';
import type { AppController } from './controller.ts';
import { focusList } from './listFocus.ts';
import { memoRowId } from './rowId.ts';
import { MEMO_DRAG } from './SidebarPane.tsx';
import { Bars, Waveform } from './Waveform.tsx';
import { TranscribeStatus } from './TranscribeStatus.tsx';

const PROBLEMS: Readonly<Record<Memo['status'], string | null>> = {
  ok: null,
  'no-metadata': null,
  'audio-missing': 'Audio missing',
  unreadable: 'Details unreadable',
  newer: 'Made by a newer Voxlet',
};

/** A row's right-click menu (§17): catalog commands on the memo it selects. */
const ROW_MENU = [
  'playback.toggle',
  'edit.rename',
  'edit.trim',
  'edit.move',
  'edit.transcribe',
  '|',
  'edit.delete',
] as const;

/**
 * Keeps the selected row on screen as ↑ and ↓ move it, and the keyboard on it: Preact calls this when the row
 * becomes the selected one.
 */
function reveal(row: HTMLElement | null): void {
  row?.scrollIntoView({ block: 'nearest' });
  followFocus(row);
}

/** Double-clicking a title edits it (§8.1); elsewhere on the row it plays. */
function startRename(e: MouseEvent, app: AppController, key: string): void {
  e.stopPropagation();
  if (app.readOnly.peek()) return;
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
    focusList();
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

/**
 * The recording in progress, at the top of the list (§5.1): its live waveform and running time. Its own component,
 * so the time ticking redraws this row and not the list. With reduced motion it shows the level as a bar (§21).
 */
function LiveRow({ app }: { readonly app: AppController }) {
  const { recorder } = app;
  if (recorder.state.value === 'idle') return null;
  const paused = recorder.state.value === 'paused';
  return (
    <div class="vx-memo vx-memo-live" aria-hidden="true">
      <div class="vx-memo-text">
        <span class="vx-memo-title">New Recording</span>
        <span class="vx-memo-meta">{paused ? 'Paused' : 'Recording'}</span>
      </div>
      <Bars heights={recorder.bars.value} bars={LIVE_BARS} class="vx-memo-wave vx-live-wave" />
      <span class="vx-level vx-live-level">
        <span style={{ transform: `scaleX(${Math.min(1, recorder.level.value * 1.4)})` }} />
      </span>
      <span class="vx-memo-duration">{formatDuration(recorder.elapsedMs.value)}</span>
    </div>
  );
}

/** Where a row's menu opens from the keyboard: under the row's title. */
function below(row: HTMLElement): { readonly x: number; readonly y: number } {
  const r = row.getBoundingClientRect();
  return { x: r.left + 16, y: r.bottom };
}

/** What an empty list says: still reading, nothing matches the search, or nothing here yet. */
function emptyText(app: AppController): string {
  if (!app.library.value?.loaded.value) return 'Reading the folder…';
  const query = app.sidebar.query.value.trim();
  if (query) return `No recordings match “${query}”.`;
  const how = touchOnly() ? 'Tap the record button' : 'Press ⌘N';
  if (app.sidebar.view.value.kind !== 'all') return `No recordings here. ${how} to record one into it.`;
  return `No recordings. ${how} to record.`;
}

/** A phone or tablet with no mouse, where a key to press means nothing. */
function touchOnly(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(hover: none) and (pointer: coarse)').matches;
}

/**
 * The memo list (PRD §6.2): newest first, one focus stop, the selection moved by ↑ and ↓. The selected row is
 * the list's one Tab stop and the keyboard follows the selection; with none selected, the first row is.
 */
export function MemoList({
  app,
  catalog,
}: {
  readonly app: AppController;
  readonly catalog: CommandCatalog;
}) {
  const [menu, setMenu] = useState<{ readonly x: number; readonly y: number } | null>(null);
  const memos = app.sidebar.visible.value;
  const selected = app.selected.value;
  const shown = memos.some((m) => m.key === selected);
  const renaming = app.edits.renaming.value;
  const now = new Date(app.now.value);
  if (!app.library.value) return <main class="vx-list vx-list-empty" />;
  if (memos.length === 0)
    return (
      <main class="vx-list vx-list-empty">
        <LiveRow app={app} />
        <p>{emptyText(app)}</p>
      </main>
    );
  return (
    <main class="vx-list">
      <LiveRow app={app} />
      <div role="listbox" aria-label="Recordings" class="vx-memos" data-roving>
        {memos.map((m, i) => {
          const problem = PROBLEMS[m.status];
          return (
            <div
              key={m.key}
              id={memoRowId(m.key)}
              role="option"
              aria-selected={m.key === selected}
              tabIndex={(shown ? m.key === selected : i === 0) ? 0 : -1}
              ref={m.key === selected ? reveal : null}
              class="vx-memo"
              // Tabbing into a list with nothing selected selects the row the keyboard lands on.
              onFocus={() => {
                if (!shown) void app.select(m.key);
              }}
              onClick={() => void app.select(m.key)}
              onDblClick={() => void app.playPause()}
              onContextMenu={(e) => {
                e.preventDefault();
                // A context menu key that the browser turns into this event comes with no pointer place.
                const at = e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : below(e.currentTarget);
                e.currentTarget.focus();
                void app.select(m.key).then(() => setMenu(at));
              }}
              onKeyDown={(e) => {
                if (e.key !== 'ContextMenu' && !(e.key === 'F10' && e.shiftKey)) return;
                e.preventDefault();
                const at = below(e.currentTarget);
                void app.select(m.key).then(() => setMenu(at));
              }}
              draggable={m.status === 'ok' && m.key !== renaming && !app.readOnly.value}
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
                  {app.transcribing.status(m.key) ? (
                    <TranscribeStatus app={app} memoKey={m.key} class="vx-memo-transcribing" />
                  ) : (
                    m.meta?.transcript && <span class="vx-memo-transcript">Transcript</span>
                  )}
                </span>
              </div>
              <Waveform peaks={m.meta?.peaks ?? ''} bars={40} class="vx-memo-wave" />
              <span class="vx-memo-duration">{m.durationMs > 0 ? formatDuration(m.durationMs) : ''}</span>
            </div>
          );
        })}
      </div>
      {menu && (
        <PopupMenu
          label="Memo"
          catalog={catalog}
          items={ROW_MENU}
          x={menu.x}
          y={menu.y}
          onClose={() => {
            setMenu(null);
            // The keyboard goes back to the list; a command that opens a field or dialog takes it after.
            focusList();
          }}
        />
      )}
    </main>
  );
}
