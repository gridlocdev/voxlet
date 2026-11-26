import { Icon, after, rovingStep, type CommandCatalog } from '@voxlet/ui';
import type { AppController } from './controller.ts';
import { focusList } from './listFocus.ts';
import { ALL, UNFILED, folderView, type View } from './sidebar.ts';
import { tip } from './Toolbar.tsx';

/** What a memo row carries when dragged onto a folder (§11). */
export const MEMO_DRAG = 'application/x-voxlet-memo';

const sameView = (a: View, b: View) =>
  a.kind === b.kind && (a.kind !== 'folder' || (b.kind === 'folder' && a.name === b.name));

/** A folder's name edited in place (§11): Enter saves, Escape cancels, leaving the field saves too. */
function FolderField({ app, name }: { readonly app: AppController; readonly name: string }) {
  let done = false;
  const finish = (value: string | null) => {
    if (done) return;
    done = true;
    if (value === null) app.sidebar.cancelRename();
    else void app.sidebar.finishRename(value);
    if (!focusList()) document.querySelector<HTMLElement>('.vx-search')?.focus();
  };
  return (
    <input
      class="vx-folder-rename"
      type="text"
      aria-label="Folder name"
      maxLength={120}
      value={name}
      ref={(el) => {
        if (el && document.activeElement !== el) {
          el.focus();
          el.select();
        }
      }}
      onKeyDown={(e) => {
        if (e.isComposing) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          finish(e.currentTarget.value);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          finish(null);
        }
      }}
      onBlur={(e) => finish(e.currentTarget.value)}
    />
  );
}

/**
 * The current place's ref: when ↑ or ↓ shows another place, the keyboard moves with it. Only from inside the
 * places: showing a view from the list, a menu or ⌘K leaves the keyboard where it is.
 */
function stayWithPlace(button: HTMLButtonElement | null): void {
  const active = button?.ownerDocument.activeElement;
  if (button && active !== button && button.closest('[data-roving]')?.contains(active ?? null))
    button.focus();
}

/** One place in the sidebar; a folder (or Unfiled) takes memo rows dropped on it. */
function Place(props: {
  readonly app: AppController;
  readonly view: View;
  readonly label: string;
  readonly icon: string;
  readonly count: number;
  /** Where a dropped memo goes, if one can be dropped here. */
  readonly dropInto?: string;
}) {
  const { app, view } = props;
  const current = sameView(app.sidebar.view.value, view);
  const renaming = view.kind === 'folder' && app.sidebar.renaming.value === view.name;
  const drop = props.dropInto;
  return (
    <li
      class={`vx-place${current ? ' vx-place-current' : ''}`}
      onDragOver={(e) => {
        if (drop !== undefined && !app.readOnly.peek() && e.dataTransfer?.types.includes(MEMO_DRAG)) {
          e.preventDefault();
          e.currentTarget.classList.add('vx-drop');
        }
      }}
      onDragLeave={(e) => e.currentTarget.classList.remove('vx-drop')}
      onDrop={(e) => {
        e.currentTarget.classList.remove('vx-drop');
        const key = e.dataTransfer?.getData(MEMO_DRAG);
        if (drop === undefined || !key || app.readOnly.peek()) return;
        e.preventDefault();
        void app.sidebar.move(key, drop);
      }}
    >
      {renaming ? (
        <span class="vx-place-button">
          <Icon name={props.icon} />
          <FolderField app={app} name={view.name} />
        </span>
      ) : (
        <button
          type="button"
          class="vx-place-button"
          aria-current={current ? 'true' : undefined}
          tabIndex={current ? 0 : -1}
          ref={current ? stayWithPlace : null}
          onClick={() => app.sidebar.show(view)}
          onDblClick={() => view.kind === 'folder' && !app.readOnly.peek() && app.sidebar.startRename()}
        >
          <Icon name={props.icon} />
          <span class="vx-place-label">{props.label}</span>
          <span class="vx-place-count">{props.count}</span>
        </button>
      )}
    </li>
  );
}

/** The sidebar (PRD §6.1): All Recordings, Unfiled, the folders by name, Recently Deleted. */
export function Sidebar({ app, catalog }: { readonly app: AppController; readonly catalog: CommandCatalog }) {
  const library = app.library.value;
  if (!library) return null;
  const memos = app.memos.value;
  const inFolder = (folder: string) => memos.filter((m) => m.folder === folder).length;
  const views = [ALL, UNFILED, ...library.folders.value.map(folderView)];
  const at = views.findIndex((v) => sameView(v, app.sidebar.view.value));
  return (
    <nav class="vx-sidebar" aria-label="Folders">
      <ul
        class="vx-places"
        data-roving
        // One Tab stop, like the list: the arrows show the place above or below, and the keyboard follows.
        onKeyDown={(e) => {
          if (!(e.target instanceof HTMLButtonElement)) return;
          const next = rovingStep(e.key, at, views.length, false);
          if (next === null) return;
          e.preventDefault();
          app.sidebar.show(views[next]!);
        }}
      >
        <Place app={app} view={ALL} label="All Recordings" icon="list" count={memos.length} />
        <Place app={app} view={UNFILED} label="Unfiled" icon="square" count={inFolder('')} dropInto="" />
        {library.folders.value.map((f) => (
          <Place
            key={f}
            app={app}
            view={folderView(f)}
            label={f}
            icon="folder"
            count={inFolder(f)}
            dropInto={f}
          />
        ))}
      </ul>
      <div class="vx-sidebar-foot">
        <button
          type="button"
          class="vx-place-button"
          title={tip(catalog, 'file.trash')}
          onClick={() => catalog.run('file.trash')}
        >
          <Icon name="trash" />
          <span class="vx-place-label">Recently Deleted</span>
        </button>
        <button
          type="button"
          class="vx-icon-button"
          aria-label="New Folder"
          title={tip(catalog, 'folder.new')}
          onClick={() => catalog.run('folder.new')}
        >
          <Icon name="plus" />
        </button>
      </div>
    </nav>
  );
}

/** The search box over the list (§16): every word must match; Escape clears it. */
export function SearchBox({ app }: { readonly app: AppController }) {
  if (!app.library.value) return null;
  return (
    <div class="vx-search-row">
      <Icon name="search" />
      <input
        class="vx-search"
        type="search"
        aria-label="Search recordings"
        placeholder="Search"
        spellcheck={false}
        value={app.sidebar.query.value}
        onInput={(e) => (app.sidebar.query.value = e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.isComposing) return;
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            app.sidebar.query.value = '';
            // The list comes back on the next render when nothing matched.
            after(0, focusList);
          } else if (e.key === 'ArrowDown' || e.key === 'Enter') {
            e.preventDefault();
            focusList();
          }
        }}
      />
    </div>
  );
}
