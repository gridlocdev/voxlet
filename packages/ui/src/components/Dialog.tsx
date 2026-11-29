import type { ComponentChildren } from 'preact';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { isComposingKey, isSubmitKey, isUndoKey } from '../commands/shortcut.ts';
import { focusables, trapTab } from './focusTrap.ts';
import { focusBack, keepReturn, keptReturn, returnFor } from './roving.ts';

/**
 * The one modal dialog: labelled by its title, Escape and a click on the backdrop close it, ⌘Enter (Ctrl+Enter)
 * presses its main button from any field, Tab stays inside it, focus moves in when it opens and goes back where it
 * was when it closes.
 */
export function Dialog(props: {
  readonly title: string;
  readonly onClose: () => void;
  readonly class?: string;
  readonly children: ComponentChildren;
  readonly actions?: ComponentChildren;
  readonly onSubmit?: () => void;
  /** Escape, when it means something other than a click outside (a new event's popover, §7.1). */
  readonly onEscape?: (e: KeyboardEvent) => void;
  /**
   * A popover: placed beside this element (right, else left, else below) over a clear backdrop, with an arrow
   * at it. The function runs once, when the popover opens; null centres it.
   */
  readonly anchor?: () => Element | null;
  /** Runs when the dialog leaves the page, however it goes: closed, or replaced by a more urgent question. */
  readonly onGone?: () => void;
}) {
  const ref = useRef<HTMLFormElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const titleId = useId();
  // Taken while rendering: the body's own effects run first and may already have moved focus inside. When the
  // opener was an item of a list or menu, the keyboard goes back to that group's current item: the selection may
  // have moved, or the item been deleted, while the dialog was open. A dialog opened from another dialog sends
  // the keyboard where that one would have: its opener is gone by the time it closes.
  const [back] = useState(() => returnFor(document.activeElement as HTMLElement | null));
  const gone = useRef(props.onGone);
  gone.current = props.onGone;
  // A layout effect, so its clean-up is in place as soon as the dialog shows, not only after the next frame.
  useLayoutEffect(() => () => gone.current?.(), []);
  useLayoutEffect(() => {
    const b = box.current;
    const anchor = props.anchor;
    if (!anchor || !b) return;
    placeBeside(b, anchor(), true);
    // A popover that grows (a field added) moves to stay on screen.
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(() => placeBeside(b, anchor(), false));
    watch.observe(b);
    return () => watch.disconnect();
  }, []);
  useEffect(() => {
    const root = ref.current;
    keepReturn(root, back);
    const first = root && (root.querySelector<HTMLElement>('[data-autofocus]') ?? focusables(root)[0]);
    if (!root?.contains(document.activeElement)) first?.focus();
    return () => {
      const to = keptReturn(root, back);
      focusBack(to.opener, to.group, root);
    };
  }, []);
  return (
    <div
      class={props.anchor ? 'vx-backdrop vx-backdrop-clear' : 'vx-backdrop'}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
    >
      {/* Keys are handled on the whole box (focusable, so a click on empty space keeps focus in it). */}
      <div
        ref={box}
        class={`vx-dialog ${props.anchor ? 'vx-popover' : ''} ${props.class ?? ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={(e) => {
          if (isComposingKey(e)) return;
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            if (props.onEscape) props.onEscape(e);
            else props.onClose();
          } else if (isSubmitKey(e)) {
            e.preventDefault();
            e.stopPropagation();
            if (ref.current) pressMainButton(ref.current);
          } else if (isUndoKey(e) && !keepsOwnUndo(e.target)) {
            // The browser's own undo would take back typing in a field behind the dialog, and move the keyboard
            // there. A text field in the dialog keeps its undo.
            e.preventDefault();
            e.stopPropagation();
          } else if (ref.current) {
            trapTab(ref.current, e);
          }
        }}
      >
        <form
          ref={ref}
          autocomplete="off"
          onSubmit={(e) => {
            e.preventDefault();
            props.onSubmit?.();
          }}
        >
          <h2 id={titleId}>{props.title}</h2>
          <div class="vx-dialog-body">{props.children}</div>
          {props.actions && <div class="vx-dialog-actions">{props.actions}</div>}
        </form>
      </div>
    </div>
  );
}

/**
 * ⌘Enter does what a click on the dialog's main button does: its submit button, else its primary one (a Done that
 * closes a dialog that saves as you go). The focused field lets go first, so a value it saves on blur is kept. A
 * disabled button does nothing, as a click on it would, and neither does a destructive one.
 */
function pressMainButton(form: HTMLFormElement): void {
  const main =
    form.querySelector<HTMLButtonElement>('.vx-dialog-actions button[type="submit"]') ??
    form.querySelector<HTMLButtonElement>('.vx-dialog-actions .vx-button-primary');
  // A button that deletes or discards is never pressed from the keyboard this way: it takes a click or Tab.
  if (!main || main.disabled || main.classList.contains('vx-button-danger')) return;
  const field = form.ownerDocument.activeElement;
  if (field instanceof HTMLElement && field !== main && form.contains(field)) field.blur();
  main.click();
}

/** Input types that hold typed text, so ⌘Z in them undoes typing. A radio or checkbox has none. */
const TEXT_INPUTS = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number']);

function keepsOwnUndo(target: EventTarget | null): boolean {
  if (target instanceof HTMLTextAreaElement) return true;
  if (target instanceof HTMLInputElement) return TEXT_INPUTS.has(target.type);
  return target instanceof HTMLElement && target.isContentEditable;
}

/** The gap between a popover and its element, and the window edge it keeps clear of. */
const GAP = 10;

/** Puts a popover beside `target`: right, else left, else below, kept inside the window (§7.2). */
function placeBeside(box: HTMLElement, target: Element | null, scroll: boolean): void {
  if (!target) return;
  if (scroll) target.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  const r = target.getBoundingClientRect();
  const w = box.offsetWidth;
  const h = box.offsetHeight;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const clamp = (v: number, max: number) => Math.max(GAP, Math.min(v, max - GAP));
  let side: 'right' | 'left' | 'below';
  let left: number;
  let top: number;
  if (r.right + GAP + w <= vw - GAP || r.left - GAP - w >= GAP) {
    side = r.right + GAP + w <= vw - GAP ? 'right' : 'left';
    left = side === 'right' ? r.right + GAP : r.left - GAP - w;
    top = clamp(r.top + r.height / 2 - h / 2, vh - h);
  } else {
    side = 'below';
    left = clamp(r.left + r.width / 2 - w / 2, vw - w);
    top = clamp(r.bottom + GAP, vh - h);
  }
  box.style.left = `${left}px`;
  box.style.top = `${top}px`;
  box.dataset.side = side;
  // The arrow points at the middle of the element, as far as the popover's own edge allows.
  const arrow = side === 'below' ? r.left + r.width / 2 - left : r.top + r.height / 2 - top;
  box.style.setProperty('--vx-arrow', `${Math.max(16, Math.min(arrow, (side === 'below' ? w : h) - 16))}px`);
}
