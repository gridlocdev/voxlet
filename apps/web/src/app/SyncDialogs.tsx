import { useState } from 'preact/hooks';
import { Dialog, type SyncConflict } from '@voxlet/ui';
import type { AppController } from './controller.ts';

const SIDE = { changed: 'changed', deleted: 'was deleted' } as const;

/** A memo changed on the NAS and here (PRD §12, §10). Nothing is copied until the user picks. */
export function SyncConflictDialog({
  app,
  conflict,
}: {
  readonly app: AppController;
  readonly conflict: SyncConflict;
}) {
  const sync = app.sync!;
  const bothThere = conflict.local === 'changed' && conflict.remote === 'changed';
  return (
    <Dialog
      title={`“${conflict.title}” changed on the NAS and here`}
      onClose={() => sync.later()}
      onSubmit={() => void sync.resolve('both')}
      actions={
        <>
          <button type="button" class="vx-button" onClick={() => void sync.resolve('theirs')}>
            Use Theirs
          </button>
          <button type="button" class="vx-button" onClick={() => void sync.resolve('mine')}>
            Keep Mine
          </button>
          <button type="submit" class="vx-button vx-button-primary" data-autofocus>
            Keep Both
          </button>
        </>
      }
    >
      <p>
        Since the last sync, this memo {SIDE[conflict.local]} here and {SIDE[conflict.remote]} on the NAS.
        {bothThere
          ? ` Keep Both saves your version as “${conflict.title} copy” and takes the NAS’s.`
          : ' Keep Both keeps the one that is still there.'}
      </p>
    </Dialog>
  );
}

/** Settings → Sync (§12), in the desktop app. Taken when the field loses focus, not on every key. */
export function SyncSettings({ app }: { readonly app: AppController }) {
  const s = app.settings.value;
  const [url, setUrl] = useState(s.syncServer);
  const [token, setToken] = useState(s.syncToken);
  const commit = () => {
    const next = { syncServer: url.trim(), syncToken: token.trim() };
    if (next.syncServer === s.syncServer && next.syncToken === s.syncToken) return;
    app.update(next);
    app.sync?.restart();
  };
  return (
    <>
      <label class="vx-field">
        <span>Sync with NAS</span>
        <input
          type="url"
          placeholder="http://nas.local:8812"
          value={url}
          onInput={(e) => setUrl(e.currentTarget.value)}
          onBlur={commit}
        />
      </label>
      <label class="vx-field">
        <span>NAS token</span>
        <input
          type="password"
          autocomplete="off"
          value={token}
          onInput={(e) => setToken(e.currentTarget.value)}
          onBlur={commit}
        />
      </label>
    </>
  );
}
