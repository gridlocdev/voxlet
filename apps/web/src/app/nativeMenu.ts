/** The desktop menu bar, made from the command catalog (PRD §17). */
import { effect } from '@preact/signals';
import {
  COMMAND_GROUPS,
  toAccelerator,
  type Command,
  type CommandCatalog,
  type NativeMenuItem,
  type Shortcut,
  debounce,
  isMac,
} from '@voxlet/ui';
import type { AppController } from './controller.ts';

/** Separators go before these ids. */
const BREAKS = new Set([
  'file.openFolder',
  'folder.new',
  'app.settings',
  'edit.move',
  'playback.back',
  'playback.slower',
]);

/** Cut, Copy, Paste and Select All are the system's own items, so text fields get real clipboard events. */
const CLIPBOARD_ROLES: readonly NativeMenuItem[] = [
  { role: 'cut' },
  { role: 'copy' },
  { role: 'paste' },
  { role: 'selectAll' },
];

/**
 * Only ⌘/Ctrl chords become accelerators. A plain key (Space, D, 1) as an accelerator would be taken from
 * every text field, so the page's own key handling keeps those; the menu still shows them in the title.
 */
function accelerator(s: Shortcut | undefined): string | undefined {
  return s && (s.mod || s.ctrl) ? toAccelerator(s) : undefined;
}

function item(catalog: CommandCatalog, c: Command, mac: boolean): NativeMenuItem {
  const chord = c.sequences.find((s) => s.length === 1 && accelerator(s[0]));
  const accel = chord ? accelerator(chord[0]) : undefined;
  const keys = accel ? '' : catalog.keys(c, mac).join(' ');
  return {
    label: keys ? `${c.title}\t${keys}` : c.title,
    command: c.id,
    // A dialog open lets only its own command through, from the menu as from the keyboard.
    enabled: catalog.isEnabled(c) && (catalog.gate?.(c) ?? true),
    ...(accel ? { accelerator: accel } : {}),
    ...(c.checked ? { type: 'checkbox' as const, checked: c.checked() } : {}),
  };
}

/** The menu bar: one menu per command group, in catalog order, with each command's current state. */
export function nativeMenu(catalog: CommandCatalog, mac = isMac): NativeMenuItem[] {
  return COMMAND_GROUPS.map((group) => {
    const items: NativeMenuItem[] = [];
    for (const c of catalog.all) {
      if (c.group !== group || c.hidden || c.keysOnly) continue;
      if (BREAKS.has(c.id) && items.length > 0) items.push({ type: 'separator' });
      items.push(item(catalog, c, mac));
    }
    if (group === 'Edit')
      items.push(...(items.length > 0 ? [{ type: 'separator' as const }] : []), ...CLIPBOARD_ROLES);
    return { label: group, submenu: items };
  }).filter((m) => 'submenu' in m && m.submenu && m.submenu.length > 0);
}

/** Sends the menu, skipping one identical to the last (the app builds the whole bar again for each). */
export function menuSender(send: (menu: readonly NativeMenuItem[]) => void): {
  send(menu: readonly NativeMenuItem[]): boolean;
  forget(): void;
} {
  let last = '';
  return {
    send(menu) {
      const key = JSON.stringify(menu);
      if (key === last) return false;
      last = key;
      send(menu);
      return true;
    },
    forget() {
      last = '';
    },
  };
}

/** Calls `changed` (on the next tick, at most every `settleMs`) when anything a menu item reads may have moved. */
export function watchMenuInputs(app: AppController, changed: () => void, settleMs = 100): () => void {
  const later = debounce(settleMs, changed);
  const stop = effect(() => {
    void app.settings.value;
    void app.dialog.value;
    void app.folderPrompt.value;
    void app.library.value;
    void app.memos.value;
    void app.recorder.state.value;
    void app.player.current.value;
    later.call();
  });
  return () => {
    later.cancel();
    stop();
  };
}
