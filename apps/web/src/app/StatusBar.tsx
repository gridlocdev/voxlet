import { Icon } from '@voxlet/ui';
import type { AppController } from './controller.ts';
import { syncStatus } from './syncing.ts';

/** The status bar: the latest notice with its action, read out by a polite live region (PRD §13). */
export function StatusBar({ app }: { readonly app: AppController }) {
  const notice = app.notice.value;
  const store = app.library.value?.store;
  const count = app.sidebar.visible.value.length;
  const sync = app.sync && syncStatus(app.sync.state.value, app.sync.conflicts.value.length, app.timeZone);
  return (
    <footer class="vx-status">
      <div class={`vx-notice${notice?.tone === 'error' ? ' vx-notice-error' : ''}`}>
        {notice ? (
          <>
            <span>{notice.text}</span>
            {notice.action && (
              <button
                type="button"
                class="vx-link-button"
                onClick={() => {
                  const run = notice.action!.run;
                  app.dismissNotice();
                  run();
                }}
              >
                {notice.action.label}
              </button>
            )}
            {notice.sticky && (
              <button
                type="button"
                class="vx-icon-button vx-small"
                aria-label="Dismiss"
                onClick={() => app.dismissNotice()}
              >
                <Icon name="x" />
              </button>
            )}
          </>
        ) : (
          store && <span class="vx-count">{count === 1 ? '1 memo' : `${count} memos`}</span>
        )}
      </div>
      {sync && <span class="vx-sync">{sync}</span>}
      {store?.isPrivate && (
        <span
          class="vx-where"
          title="These memos are kept in this browser’s own storage, not in a folder you can see."
        >
          Stored in this browser
        </span>
      )}
      {store?.where && (
        <span class="vx-where" title={store.where}>
          Folder: {store.name}
        </span>
      )}
      <div class="vx-live" role="status" aria-live="polite" aria-atomic="true">
        {app.announcement.value}
      </div>
    </footer>
  );
}
