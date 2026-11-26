import { useState } from 'preact/hooks';
import type { CommandCatalog } from '../commands/command.ts';
import { Icon } from './Icon.tsx';
import { followFocus, rovingStep } from './roving.ts';

/**
 * A right-click or ⋯ menu made of catalog commands (`|` is a separator), so titles, ticks and enabled states
 * match every other way in. ↑ ↓ Home End move, Enter or Space runs, Escape or a click outside closes. The
 * highlighted item is the menu's state, moved by the keys and the pointer alike, and the keyboard follows it. It
 * takes the keyboard as it arrives (a ref callback, not an effect) and keeps itself inside the window.
 */
export function PopupMenu(props: {
  readonly label: string;
  readonly catalog: CommandCatalog;
  readonly items: readonly string[];
  readonly x: number;
  readonly y: number;
  readonly onClose: () => void;
}) {
  const { catalog } = props;
  // The items the keys move through: enabled commands, in order.
  const live = props.items.filter((id) => {
    const c = id === '|' ? undefined : catalog.get(id);
    return c !== undefined && catalog.isEnabled(c);
  });
  const [active, setActive] = useState(0);
  const current = live[Math.min(active, live.length - 1)];
  const place = (el: HTMLDivElement | null) => {
    if (!el || el.dataset.placed) return;
    el.dataset.placed = '1';
    const x = props.x + el.offsetWidth > innerWidth - 4 ? Math.max(4, props.x - el.offsetWidth) : props.x;
    const y = props.y + el.offsetHeight > innerHeight - 4 ? Math.max(4, props.y - el.offsetHeight) : props.y;
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    el.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const next =
      e.key === 'ArrowLeft' || e.key === 'ArrowRight' ? null : rovingStep(e.key, active, live.length, true);
    if (next !== null) setActive(next);
    else if (e.key === 'Escape' || e.key === 'Tab') props.onClose();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <div
      class="vx-menu-backdrop"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        props.onClose();
      }}
    >
      <div ref={place} class="vx-menu" role="menu" aria-label={props.label} data-roving onKeyDown={onKeyDown}>
        {props.items.map((id, i) => {
          if (id === '|') return <div key={i} class="vx-menu-sep" role="separator" />;
          const c = catalog.get(id);
          if (!c) return null;
          const checked = c.checked?.();
          const on = id === current;
          return (
            <button
              key={id}
              type="button"
              role={checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
              aria-checked={checked}
              class={on ? 'vx-menu-item vx-current' : 'vx-menu-item'}
              tabIndex={on ? 0 : -1}
              ref={on ? followFocus : null}
              disabled={!catalog.isEnabled(c)}
              title={catalog.whyDisabled(c) ?? undefined}
              onPointerMove={() => {
                const at = live.indexOf(id);
                if (at >= 0 && at !== active) setActive(at);
              }}
              onClick={() => {
                catalog.run(id);
                props.onClose();
              }}
            >
              <span class="vx-menu-check">{checked && <Icon name="check" />}</span>
              <span class="vx-menu-title">{c.title}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
