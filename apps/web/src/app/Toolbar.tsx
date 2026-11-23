import { formatDuration } from '@voxlet/core';
import { Icon, type CommandCatalog } from '@voxlet/ui';
import type { AppController } from './controller.ts';
import { RecordFromSelect } from './RecordFrom.tsx';

/** "Title (key)" for a toolbar tooltip, from the command's first shortcut. */
export function tip(catalog: CommandCatalog, id: string, title?: string): string {
  const c = catalog.get(id);
  if (!c) return title ?? id;
  const keys = catalog.keys(c).join(' ');
  return keys ? `${title ?? c.title} (${keys})` : (title ?? c.title);
}

/**
 * The toolbar row (PRD §6.1): the record button, Record from in the desktop app (§5.5), the running time and pause
 * while recording, then the folder name. In the desktop app on macOS it is the title bar too, and its empty space drags the window.
 */
export function Toolbar({ app, catalog }: { readonly app: AppController; readonly catalog: CommandCatalog }) {
  const state = app.recorder.state.value;
  const recording = state === 'recording' || state === 'paused';
  const blocked = app.recordBlocked.value;
  const library = app.library.value;
  return (
    <header class="vx-toolbar">
      {library && (
        <button
          type="button"
          class="vx-icon-button"
          aria-label={app.settings.value.sidebar ? 'Hide Sidebar' : 'Show Sidebar'}
          aria-pressed={app.settings.value.sidebar}
          title={tip(catalog, 'view.sidebar', app.settings.value.sidebar ? 'Hide Sidebar' : 'Show Sidebar')}
          onClick={() => catalog.run('view.sidebar')}
        >
          <Icon name="panel-left" />
        </button>
      )}
      <button
        type="button"
        class={`vx-record${recording ? ' vx-recording' : ''}`}
        aria-label={recording ? 'Stop Recording' : 'New Recording'}
        title={
          blocked && !recording
            ? blocked
            : tip(catalog, 'record.toggle', recording ? 'Stop Recording' : 'New Recording')
        }
        disabled={!recording && (!!blocked || state !== 'idle')}
        onClick={() => catalog.run('record.toggle')}
      >
        <span class="vx-record-dot" />
      </button>
      {app.recorder.systemAudio && <RecordFromSelect app={app} header class="vx-record-from" />}
      {recording && (
        <>
          <span class="vx-rec-time" aria-hidden="true">
            {formatDuration(app.recorder.elapsedMs.value)}
          </span>
          <span class="vx-level" aria-hidden="true">
            <span style={{ transform: `scaleX(${Math.min(1, app.recorder.level.value * 1.4)})` }} />
          </span>
          <button
            type="button"
            class="vx-icon-button"
            aria-label={state === 'paused' ? 'Resume Recording' : 'Pause Recording'}
            title={tip(catalog, 'record.pause', state === 'paused' ? 'Resume Recording' : 'Pause Recording')}
            onClick={() => catalog.run('record.pause')}
          >
            <Icon name={state === 'paused' ? 'mic' : 'pause'} />
          </button>
        </>
      )}
      <div class="vx-toolbar-space" />
      <h1 class="vx-folder-name">{library?.store.name ?? 'Voxlet'}</h1>
      <div class="vx-toolbar-space" />
      <button
        type="button"
        class="vx-icon-button"
        aria-label="Command Menu"
        title={tip(catalog, 'help.commands')}
        onClick={() => catalog.run('help.commands')}
      >
        <Icon name="command" />
      </button>
      <button
        type="button"
        class="vx-icon-button"
        aria-label="Settings"
        title={tip(catalog, 'app.settings', 'Settings')}
        onClick={() => catalog.run('app.settings')}
      >
        <Icon name="settings" />
      </button>
    </header>
  );
}
