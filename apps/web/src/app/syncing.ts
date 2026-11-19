/**
 * Sync with a NAS server in the desktop app (PRD §12): when it runs, one pass at a time, what the status bar says,
 * and the conflicts the user answers one by one.
 */
import { computed, signal } from '@preact/signals';
import {
  NasAuthError,
  SyncEngine,
  debounce,
  every,
  type Library,
  type SyncChoice,
  type SyncConflict,
  type SyncRemote,
} from '@voxlet/ui';
import { message } from './edits.ts';
import type { Notice } from './host.ts';

/** Passes run 2 s after a change here, and every 60 s. */
export const SYNC_AFTER_CHANGE_MS = 2_000;
export const SYNC_EVERY_MS = 60_000;

export type SyncState =
  | { readonly kind: 'off' }
  | { readonly kind: 'syncing' }
  | { readonly kind: 'synced'; readonly at: number }
  | { readonly kind: 'unreachable' }
  | { readonly kind: 'refused' };

export interface SyncingHost {
  library(): Library | null;
  /** The server's URL and token from Settings; an empty URL is off. */
  server(): { readonly url: string; readonly token: string };
  /** The server's side, reached the way this app can (the desktop app's bridge). */
  remote(url: string, token: string | null): SyncRemote;
  now(): number;
  readonly timeZone: string | undefined;
  say(text: string, options?: Omit<Notice, 'text'>): void;
  /** The list was read again after memos came in: the selection may be gone. */
  refreshed(): Promise<void>;
}

export class Syncing {
  readonly state = signal<SyncState>({ kind: 'off' });
  /** Conflicts waiting for an answer, oldest first; the dialog asks about the first. */
  readonly conflicts = signal<readonly SyncConflict[]>([]);
  readonly asking = computed(() => this.conflicts.value[0] ?? null);
  /** Sync Now is on: a server is set and a folder is open. */
  readonly ready = signal(false);

  readonly #host: SyncingHost;
  readonly #soon = debounce(SYNC_AFTER_CHANGE_MS, () => void this.syncNow());
  #engine: { readonly library: Library; readonly url: string; readonly engine: SyncEngine } | null = null;
  #running: Promise<void> | null = null;
  #again = false;
  #stopTimer: (() => void) | null = null;

  constructor(host: SyncingHost) {
    this.#host = host;
  }

  /** A folder opened, or Settings changed the server: start over, and sync now. */
  restart(): void {
    this.#soon.cancel();
    this.#stopTimer?.();
    this.#stopTimer = null;
    this.#engine = null;
    this.conflicts.value = [];
    const { url } = this.#host.server();
    const on = url.trim() !== '' && this.#host.library() !== null;
    this.ready.value = on;
    this.state.value = { kind: 'off' };
    if (!on) return;
    this.#stopTimer = every(SYNC_EVERY_MS, () => void this.syncNow());
    void this.syncNow();
  }

  /** Something changed here: a pass in 2 s. */
  changed(): void {
    if (this.ready.peek()) this.#soon.call();
  }

  /** ⇧⌘Y, the timers and changes. A call while a pass runs makes one more pass after it. */
  syncNow(): Promise<void> {
    if (!this.ready.peek()) return Promise.resolve();
    if (this.#running) {
      this.#again = true;
      return this.#running;
    }
    const run = (async () => {
      do {
        this.#again = false;
        await this.#pass();
      } while (this.#again);
    })().finally(() => (this.#running = null));
    this.#running = run;
    return run;
  }

  /** The answer to the conflict the dialog shows (§10): Keep Both, Keep Mine or Use Theirs. */
  async resolve(choice: SyncChoice): Promise<void> {
    const conflict = this.asking.peek();
    const engine = this.#engine?.engine;
    if (!conflict || !engine) return;
    this.conflicts.value = this.conflicts.peek().slice(1);
    try {
      await engine.resolve(conflict, choice);
      await this.#host.refreshed();
    } catch (e) {
      this.#host.say(`Couldn’t sync “${conflict.title}”: ${message(e)}`, { tone: 'error' });
    }
  }

  /** Close the window or a dialog: the conflict waits for the next pass. */
  later(): void {
    this.conflicts.value = this.conflicts.peek().slice(1);
  }

  #current(library: Library): SyncEngine {
    const { url, token } = this.#host.server();
    if (this.#engine?.library !== library || this.#engine.url !== url) {
      const engine = new SyncEngine(library, this.#host.remote(url, token || null), {
        server: url,
        now: () => new Date(this.#host.now()),
        ...(this.#host.timeZone ? { timeZone: this.#host.timeZone } : {}),
      });
      this.#engine = { library, url, engine };
    }
    return this.#engine.engine;
  }

  async #pass(): Promise<void> {
    const library = this.#host.library();
    if (!library) return;
    const engine = this.#current(library);
    this.state.value = { kind: 'syncing' };
    try {
      const result = await engine.pass();
      if (this.#engine?.engine !== engine) return;
      this.state.value = { kind: 'synced', at: this.#host.now() };
      // A conflict already waiting keeps its place; new ones join behind it.
      const waiting = new Set(this.conflicts.peek().map((c) => c.id));
      this.conflicts.value = [
        ...this.conflicts.peek(),
        ...result.conflicts.filter((c) => !waiting.has(c.id)),
      ];
      const [first, ...more] = result.failed;
      if (first)
        this.#host.say(
          `Couldn’t sync “${first.title}”${more.length ? ` and ${more.length} more` : ''}: ${first.error}`,
          { tone: 'error' },
        );
      if (result.changedHere) await this.#host.refreshed();
    } catch (e) {
      if (this.#engine?.engine !== engine) return;
      if (e instanceof NasAuthError) this.state.value = { kind: 'refused' };
      else {
        console.warn('Sync:', e);
        this.state.value = { kind: 'unreachable' };
      }
    }
  }
}

/** What the status bar says (§12). */
export function syncStatus(state: SyncState, conflicts: number, timeZone?: string): string | null {
  if (conflicts > 0) return `Sync: ${conflicts} conflict${conflicts === 1 ? '' : 's'}`;
  switch (state.kind) {
    case 'off':
      return null;
    case 'syncing':
      return 'Syncing…';
    case 'unreachable':
      return 'Sync: NAS not reachable';
    case 'refused':
      return 'Sync: the NAS refused the token';
    case 'synced': {
      const time = new Intl.DateTimeFormat('en-GB', {
        hour: '2-digit',
        minute: '2-digit',
        ...(timeZone ? { timeZone } : {}),
      }).format(state.at);
      return `Synced ${time}`;
    }
  }
}
