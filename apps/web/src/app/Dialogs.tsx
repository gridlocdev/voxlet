import { useMemo, useState } from 'preact/hooks';
import { formatDuration, formatListDate } from '@voxlet/core';
import {
  Dialog,
  ListPopup,
  THEMES,
  filterEntries,
  isMac,
  type CommandCatalog,
  type Leftover,
  type MenuEntry,
  type Theme,
} from '@voxlet/ui';
import type { AppController, FolderPrompt } from './controller.ts';
import { shortcutGroups } from './shortcuts.ts';

/** The open dialog, if any. One at a time; a question about the folder comes before any other. */
export function Dialogs({ app, catalog }: { readonly app: AppController; readonly catalog: CommandCatalog }) {
  const prompt = app.folderPrompt.value;
  if (prompt) return <FolderPromptDialog app={app} prompt={prompt} />;
  const leftover = app.recovery.leftover.value;
  if (leftover) return <RecoveryDialog app={app} leftover={leftover} />;
  switch (app.dialog.value) {
    case 'commands':
      return <CommandMenu app={app} catalog={catalog} />;
    case 'shortcuts':
      return <ShortcutsDialog app={app} catalog={catalog} />;
    case 'settings':
      return <SettingsDialog app={app} />;
    case null:
      return null;
  }
}

/**
 * The desktop app's first start, or the folder it used last is gone (PRD §18). Voxlet keeps memos only in a
 * folder the user can see, so it asks which before showing any. Escape leaves the dialog up.
 */
function FolderPromptDialog({ app, prompt }: { readonly app: AppController; readonly prompt: FolderPrompt }) {
  return (
    <Dialog
      title={prompt.missing ? 'The memo folder is missing' : 'Where should Voxlet keep memos?'}
      onClose={() => undefined}
      onSubmit={() => app.useDefaultFolder()}
      actions={
        <>
          <button type="button" class="vx-button" onClick={() => app.openFolder()}>
            Choose Folder…
          </button>
          <button type="submit" class="vx-button vx-button-primary" data-autofocus>
            Use Documents/Voxlet
          </button>
        </>
      }
    >
      {prompt.missing ? (
        <p>
          Voxlet can’t find <span class="vx-where">{prompt.missing}</span>. If it’s on a drive that isn’t
          connected, connect it and choose it again, or pick another folder.
        </p>
      ) : (
        <p>
          Each memo is an audio file with a small .json file beside it, in a folder you choose, so other apps
          and backups can read them. Voxlet makes the Voxlet folder in Documents if you use it.
        </p>
      )}
    </Dialog>
  );
}

/** A recording the app stopped before saving (PRD §5.4). Escape asks again on the next start. */
function RecoveryDialog({ app, leftover }: { readonly app: AppController; readonly leftover: Leftover }) {
  const { startedAt, durationMs } = leftover.recording;
  const when = formatListDate(startedAt, new Date(app.now.value), app.locale, app.timeZone);
  return (
    <Dialog
      title="A recording didn’t finish"
      onClose={() => app.recovery.later()}
      onSubmit={() => void app.recovery.save()}
      actions={
        <>
          <button type="button" class="vx-button" onClick={() => void app.recovery.discard()}>
            Discard
          </button>
          <button type="submit" class="vx-button vx-button-primary" data-autofocus>
            Save It
          </button>
        </>
      }
    >
      <p>
        Voxlet stopped before saving the recording started {when}
        {durationMs > 0 ? `, ${formatDuration(durationMs)} long` : ''}. Save it as a memo, or move it to the
        trash.
      </p>
    </Dialog>
  );
}

interface Entry extends MenuEntry {
  readonly keys: string;
  readonly enabled: boolean;
}

/** ⌘K: every command, recent ones first (PRD §17). */
function CommandMenu({ app, catalog }: { readonly app: AppController; readonly catalog: CommandCatalog }) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const entries = useMemo<Entry[]>(
    () =>
      catalog.all
        .filter((c) => !c.hidden && !c.keysOnly && c.id !== 'help.commands')
        .map((c) => ({
          id: c.id,
          title: c.title,
          group: c.group,
          keywords: `${c.keywords ?? ''} ${c.description}`,
          keys: catalog.keys(c).join(' '),
          enabled: catalog.isEnabled(c),
        })),
    [catalog],
  );
  const results = filterEntries(entries, query, catalog.recentIds).slice(0, 80);
  const pick = (i: number) => {
    const entry = results[i];
    if (!entry?.enabled) return;
    app.close();
    // Let the menu close (and focus go back) before the command runs.
    queueMicrotask(() => catalog.run(entry.id));
  };
  return (
    <ListPopup
      label="Command menu"
      placeholder="Type a command…"
      query={query}
      onQuery={(q) => {
        setQuery(q);
        setIndex(0);
      }}
      index={index}
      onIndex={setIndex}
      count={results.length}
      onPick={pick}
      onClose={() => app.close()}
    >
      {results.map((e, i) => (
        <li
          key={e.id}
          id={`vx-palette-${i}`}
          role="option"
          aria-selected={i === index}
          aria-disabled={!e.enabled}
          class={e.enabled ? undefined : 'vx-disabled'}
          onPointerMove={() => setIndex(i)}
          onClick={() => pick(i)}
        >
          <span class="vx-palette-title">{e.title}</span>
          <span class="vx-palette-group">{e.group}</span>
          {e.keys && <kbd>{e.keys}</kbd>}
        </li>
      ))}
    </ListPopup>
  );
}

/** ⌘/: every shortcut, made from the catalog (PRD §17). */
function ShortcutsDialog({
  app,
  catalog,
}: {
  readonly app: AppController;
  readonly catalog: CommandCatalog;
}) {
  const groups = shortcutGroups(catalog, isMac);
  return (
    <Dialog
      title="Keyboard Shortcuts"
      class="vx-dialog-wide"
      onClose={() => app.close()}
      actions={
        <button type="button" class="vx-button vx-button-primary" onClick={() => app.close()}>
          Close
        </button>
      }
    >
      <div class="vx-shortcuts">
        {groups.map((g) => (
          <section key={g.title}>
            <h3>{g.title}</h3>
            <dl>
              {g.lines.map((l) => (
                <div key={l.title} class="vx-shortcut">
                  <dt>{l.title}</dt>
                  <dd>
                    {l.keys.map((way, i) => (
                      <span key={i} class="vx-way">
                        {i > 0 && <span class="vx-or">or</span>}
                        {way.map((k, j) => (
                          <kbd key={j}>{k}</kbd>
                        ))}
                      </span>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Dialog>
  );
}

const THEME_TITLES: Readonly<Record<Theme, string>> = { auto: 'Auto', light: 'Light', dark: 'Dark' };

/** Settings (PRD §16). Every change applies at once and is kept; there is nothing to save or cancel. */
function SettingsDialog({ app }: { readonly app: AppController }) {
  const s = app.settings.value;
  const inputs = app.inputs.value;
  // A chosen microphone that isn't connected now still shows, so the choice isn't lost silently.
  const missing = s.inputDevice && !inputs.some((d) => d.id === s.inputDevice);
  return (
    <Dialog
      title="Settings"
      onClose={() => app.close()}
      actions={
        <button type="button" class="vx-button vx-button-primary" onClick={() => app.close()}>
          Done
        </button>
      }
    >
      <div class="vx-field">
        <span id="vx-theme-label">Appearance</span>
        <div class="vx-segmented" role="radiogroup" aria-labelledby="vx-theme-label">
          {THEMES.map((t) => (
            <button
              key={t}
              type="button"
              role="radio"
              aria-checked={s.theme === t}
              onClick={() => app.setTheme(t)}
            >
              {THEME_TITLES[t]}
            </button>
          ))}
        </div>
      </div>
      <label class="vx-field">
        <span>Microphone</span>
        <select value={s.inputDevice ?? ''} onChange={(e) => app.chooseInput(e.currentTarget.value || null)}>
          <option value="">System default</option>
          {inputs.map((d) => (
            <option key={d.id} value={d.id}>
              {d.label}
            </option>
          ))}
          {missing && <option value={s.inputDevice!}>{s.inputLabel ?? 'Microphone'} (not connected)</option>}
        </select>
      </label>
      <label class="vx-field">
        <span>Echo cancellation</span>
        <input
          type="checkbox"
          checked={s.echoCancellation}
          onChange={(e) => app.update({ echoCancellation: e.currentTarget.checked })}
        />
      </label>
      <label class="vx-field">
        <span>Noise suppression</span>
        <input
          type="checkbox"
          checked={s.noiseSuppression}
          onChange={(e) => app.update({ noiseSuppression: e.currentTarget.checked })}
        />
      </label>
      <label class="vx-field">
        <span>Automatic gain</span>
        <input
          type="checkbox"
          checked={s.autoGain}
          onChange={(e) => app.update({ autoGain: e.currentTarget.checked })}
        />
      </label>
    </Dialog>
  );
}
