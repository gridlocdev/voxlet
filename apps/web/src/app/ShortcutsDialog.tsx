import { useRef, useState } from 'preact/hooks';
import {
  CAPTURE_IDLE_MS,
  Dialog,
  KeyFinder,
  captureKeys,
  isMac,
  type CommandCatalog,
  type KeyLookup,
} from '@voxlet/ui';
import type { AppController } from './controller.ts';
import { shortcutGroups } from './shortcuts.ts';

/**
 * ⌘/: every shortcut, made from the catalog (PRD §17). **Press a Shortcut** looks keys up instead of running
 * them; Escape or the Stop button ends it, and so do closing the window and half a minute without a key.
 */
export function ShortcutsDialog({
  app,
  catalog,
}: {
  readonly app: AppController;
  readonly catalog: CommandCatalog;
}) {
  const groups = shortcutGroups(catalog, isMac);
  const [listening, setListening] = useState(false);
  const [found, setFound] = useState<KeyLookup | null>(null);
  const [timedOut, setTimedOut] = useState(false);
  const stop = useRef<(() => void) | null>(null);
  // The Escape that ended listening also reaches the window; that one leaves the window open.
  const endedBy = useRef<KeyboardEvent | null>(null);
  const listen = () => {
    const finder = new KeyFinder(catalog, isMac);
    setFound(null);
    setTimedOut(false);
    setListening(true);
    stop.current = captureKeys(
      window,
      (e) => {
        const result = finder.find(e);
        if (result) setFound(result);
      },
      (why, e) => {
        stop.current = null;
        setListening(false);
        setTimedOut(why === 'timeout');
        endedBy.current = why === 'escape' ? (e ?? null) : null;
      },
    );
  };
  return (
    <Dialog
      title="Keyboard Shortcuts"
      class="vx-dialog-wide"
      onClose={() => app.close()}
      onGone={() => stop.current?.()}
      onEscape={(e) => {
        if (e !== endedBy.current) app.close();
      }}
      actions={
        <button type="button" class="vx-button vx-button-primary" onClick={() => app.close()}>
          Close
        </button>
      }
    >
      <div class="vx-key-finder">
        <button
          type="button"
          class="vx-button"
          aria-pressed={listening}
          onClick={() => (listening ? stop.current?.() : listen())}
        >
          {listening ? 'Stop' : 'Press a Shortcut…'}
        </button>
        <p class="vx-key-finder-result" role="status">
          {timedOut ? (
            <>Stopped after {CAPTURE_IDLE_MS / 1000} seconds without a key.</>
          ) : (
            <FoundKey found={found} listening={listening} />
          )}
        </p>
      </div>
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

function FoundKey({ found, listening }: { readonly found: KeyLookup | null; readonly listening: boolean }) {
  const escape = isMac ? '⎋' : 'Esc';
  if (!found)
    return listening ? (
      <>
        Press any keys to see what they do. <kbd>{escape}</kbd> stops.
      </>
    ) : (
      <>Find out what a key does.</>
    );
  const keys = found.keys.map((k, i) => <kbd key={i}>{k}</kbd>);
  if (found.kind === 'wait') return <>{keys} then the next key…</>;
  if (found.kind === 'none') return <>{keys} runs no command.</>;
  return (
    <>
      {keys} runs{' '}
      {found.commands.map((c, i) => (
        <span key={c.id}>
          {i > 0 && ' or '}
          <strong>{c.title.replace(/…$/, '')}</strong>
        </span>
      ))}
      .
    </>
  );
}
