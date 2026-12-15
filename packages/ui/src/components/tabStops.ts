/**
 * Tab and the mouse reach every control in WebKit too. There (Safari, and the desktop app on macOS and Linux) Tab
 * stops only at text fields unless the system says otherwise, and a clicked button doesn't take the keyboard. A
 * control with a tab index of its own is left out of that rule, so each one gets the index it already has elsewhere.
 */
import { options } from 'preact';

const CONTROLS: ReadonlySet<unknown> = new Set(['a', 'button', 'input', 'select']);

/** Call once, before the first render. */
export function makeControlsTabStops(): void {
  const next = options.vnode;
  options.vnode = (vnode) => {
    if (CONTROLS.has(vnode.type)) {
      const props = vnode.props as { tabIndex?: number };
      props.tabIndex ??= 0;
    }
    next?.(vnode);
  };
}
