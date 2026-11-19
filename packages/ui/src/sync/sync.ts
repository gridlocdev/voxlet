/**
 * Sync between the desktop's folder and a NAS server (PRD §12). Each pass reads the server's manifest and this
 * folder, plans memo by memo against the last synced state (`.voxlet/sync.json`), and copies, trashes or asks.
 * Every write to either side carries the version it expects, so a change made meanwhile stops that memo's copy
 * until the next pass instead of being overwritten.
 */
import { PRIVATE_DIR, syncPlan, syncSteps, type Memo, type SyncFiles } from '@voxlet/core';
import type { Library } from '../library/library.ts';
import { NotFoundError, decodeText, encodeText, type MemoStore } from '../platform/store.ts';

export const SYNC_FILE = `${PRIVATE_DIR}/sync.json`;

/** What `GET /api/manifest` lists. */
export interface Manifest {
  readonly memos: readonly {
    readonly id: string;
    readonly folder: string;
    readonly title: string;
    readonly files: SyncFiles;
  }[];
  readonly tombstones: readonly { readonly id: string; readonly deletedAt: string }[];
}

/** The server's side: its folder as a store, plus what only the server can do. */
export interface SyncRemote extends MemoStore {
  manifest(): Promise<Manifest>;
  /** Moves the memo to the server's trash; nothing when it's already gone. */
  trashMemo(id: string): Promise<void>;
}

/** A memo changed on both sides, or deleted on one and changed on the other (§12). */
export interface SyncConflict {
  readonly id: string;
  readonly title: string;
  readonly local: 'changed' | 'deleted';
  readonly remote: 'changed' | 'deleted';
}

/** Keep Both (the default), Keep Mine, Use Theirs. */
export type SyncChoice = 'both' | 'mine' | 'theirs';

export interface SyncResult {
  readonly conflicts: readonly SyncConflict[];
  /** Memos that couldn't be copied this pass, with why; the next pass tries again. */
  readonly failed: readonly { readonly title: string; readonly error: string }[];
  /** Something here changed, so the list was read again. */
  readonly changedHere: boolean;
}

export interface SyncOptions {
  /** The server's URL: another server starts from nothing synced. */
  readonly server: string;
  readonly now: () => Date;
  /** For a Keep Both copy's file name; the system's zone when left out. */
  readonly timeZone?: string;
}

/** `.voxlet/sync.json`: the server it was with, each memo's files as of the last sync, and file versions. */
interface Base {
  server: string;
  memos: Map<string, SyncFiles>;
  /** path → [size, modified, version]: a file whose size and time haven't changed isn't hashed again. */
  stamps: Map<string, readonly [number, number, string]>;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class SyncEngine {
  readonly #library: Library;
  readonly #remote: SyncRemote;
  readonly #server: string;
  readonly #now: () => Date;
  readonly #timeZone: string | undefined;
  #base: Base | null = null;
  /** The last pass's sides, for answering its conflicts. */
  #local = new Map<string, SyncFiles>();
  #remoteFiles = new Map<string, SyncFiles>();

  constructor(library: Library, remote: SyncRemote, options: SyncOptions) {
    this.#library = library;
    this.#remote = remote;
    this.#server = options.server;
    this.#now = options.now;
    this.#timeZone = options.timeZone;
  }

  get #store(): MemoStore {
    return this.#library.store;
  }

  /** One pass (§12). Callers run one at a time. */
  async pass(): Promise<SyncResult> {
    const base = await this.#loadBase();
    const manifest = await this.#remote.manifest();
    const titles = new Map(manifest.memos.map((m) => [m.id, m.title]));
    const remote = new Map(manifest.memos.map((m) => [m.id, m.files]));
    const local = await this.#localSide(base);
    this.#local = local;
    this.#remoteFiles = remote;
    const conflicts: SyncConflict[] = [];
    const failed: { title: string; error: string }[] = [];
    let changedHere = false;
    for (const action of syncPlan(base.memos, local, remote)) {
      const { id } = action;
      const title = this.#memo(id)?.title ?? titles.get(id) ?? id;
      try {
        switch (action.kind) {
          case 'same':
            base.memos.set(id, local.get(id)!);
            break;
          case 'forget':
            base.memos.delete(id);
            break;
          case 'push':
            await this.#push(id, false);
            break;
          case 'pull':
            await this.#pull(id, false);
            changedHere = true;
            break;
          case 'trash-remote':
            await this.#remote.trashMemo(id);
            base.memos.delete(id);
            break;
          case 'trash-local':
            await this.#trashHere(id);
            changedHere = true;
            break;
          case 'conflict':
            conflicts.push({ id, title, local: action.local, remote: action.remote });
            break;
        }
      } catch (e) {
        failed.push({ title, error: message(e) });
      }
    }
    await this.#saveBase();
    if (changedHere) await this.#library.refresh();
    return { conflicts, failed, changedHere };
  }

  /** The user's answer to a conflict from the last pass. */
  async resolve(conflict: SyncConflict, choice: SyncChoice): Promise<void> {
    const { id } = conflict;
    const mineGone = conflict.local === 'deleted';
    const theirsGone = conflict.remote === 'deleted';
    if (choice === 'mine' || (choice === 'both' && theirsGone)) {
      if (mineGone) {
        await this.#remote.trashMemo(id);
        this.#base!.memos.delete(id);
      } else await this.#push(id, true);
    } else {
      if (choice === 'both' && !mineGone) await this.#copyHere(id, conflict.title);
      if (theirsGone) await this.#trashHere(id);
      else await this.#pull(id, true);
    }
    await this.#saveBase();
    await this.#library.refresh();
  }

  #memo(id: string): Memo | undefined {
    return this.#library.memos.peek().find((m) => m.id === id);
  }

  async #push(id: string, force: boolean): Promise<void> {
    const mine = this.#local.get(id) ?? {};
    await this.#copy(this.#store, this.#remote, mine, this.#remoteFiles.get(id) ?? {}, force);
    this.#base!.memos.set(id, mine);
  }

  async #pull(id: string, force: boolean): Promise<void> {
    const theirs = this.#remoteFiles.get(id) ?? {};
    await this.#copy(this.#remote, this.#store, theirs, this.#local.get(id) ?? {}, force);
    this.#base!.memos.set(id, theirs);
  }

  /** `from`'s files become `to`'s: renames, then copies, then deletions, each against the version `to` had. */
  async #copy(
    from: MemoStore,
    to: MemoStore,
    mine: SyncFiles,
    theirs: SyncFiles,
    force: boolean,
  ): Promise<void> {
    const steps = syncSteps(mine, theirs);
    for (const { from: old, to: path } of steps.moves) await to.move(old, path);
    for (const path of steps.copies) {
      const { bytes } = await from.read(path);
      const known = theirs[path];
      await to.write(path, bytes, force ? {} : known !== undefined ? { expected: known } : { create: true });
    }
    for (const path of steps.removes)
      await to.remove(path).catch((e: unknown) => {
        if (!(e instanceof NotFoundError)) throw e;
      });
  }

  async #trashHere(id: string): Promise<void> {
    const memo = this.#memo(id);
    if (memo) await this.#library.trash(memo, this.#now());
    this.#base!.memos.delete(id);
  }

  /** Keep Both: this folder's version is saved again as a new memo, "<title> copy" (§10). */
  async #copyHere(id: string, title: string): Promise<void> {
    const memo = this.#memo(id);
    if (!memo?.meta) return;
    const meta = memo.meta;
    await this.#library.save(
      {
        bytes: await this.#library.audio(memo),
        mime: meta.mime,
        startedAt: new Date(meta.created),
        durationMs: meta.durationMs,
        peaks: meta.peaks,
      },
      {
        folder: memo.folder,
        title: `${title} copy`,
        ...(this.#timeZone ? { timeZone: this.#timeZone } : {}),
      },
    );
  }

  /** Every memo here with an id, and its files' versions. */
  async #localSide(base: Base): Promise<Map<string, SyncFiles>> {
    await this.#library.refresh();
    const entries = new Map<string, { size: number; modified: number }>();
    for (const dir of ['', ...this.#library.folders.peek()])
      for (const e of await this.#store.list(dir)) if (e.kind === 'file') entries.set(e.path, e);
    const side = new Map<string, SyncFiles>();
    const stamps = new Map<string, readonly [number, number, string]>();
    for (const memo of this.#library.memos.peek()) {
      if (memo.id === null || memo.status === 'newer' || memo.status === 'unreadable') continue;
      const files: Record<string, string> = {};
      for (const path of [memo.audioPath, memo.metaPath, memo.transcriptPath]) {
        if (path === null) continue;
        const entry = entries.get(path);
        const known = base.stamps.get(path);
        const version =
          entry && known && entry.modified !== 0 && known[0] === entry.size && known[1] === entry.modified
            ? known[2]
            : (await this.#store.read(path)).version;
        files[path] = version;
        if (entry) stamps.set(path, [entry.size, entry.modified, version]);
      }
      side.set(memo.id, files);
    }
    base.stamps = stamps;
    return side;
  }

  async #loadBase(): Promise<Base> {
    if (this.#base) return this.#base;
    const empty: Base = { server: this.#server, memos: new Map(), stamps: new Map() };
    const text = await this.#store.read(SYNC_FILE).then(
      (d) => decodeText(d.bytes),
      (e: unknown) => {
        if (e instanceof NotFoundError) return null;
        throw e;
      },
    );
    this.#base = text === null ? empty : (parseBase(text, this.#server) ?? empty);
    return this.#base;
  }

  async #saveBase(): Promise<void> {
    const base = this.#base!;
    const json = {
      voxlet: 1,
      server: base.server,
      memos: Object.fromEntries(base.memos),
      stamps: Object.fromEntries(base.stamps),
    };
    await this.#store.write(SYNC_FILE, encodeText(`${JSON.stringify(json, null, 2)}\n`));
  }
}

/** The saved base, or null when it's unreadable or for another server. */
function parseBase(text: string, server: string): Base | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const o = raw as { server?: unknown; memos?: unknown; stamps?: unknown };
  if (typeof o !== 'object' || o === null || o.server !== server) return null;
  const memos = new Map<string, SyncFiles>();
  for (const [id, files] of Object.entries((o.memos ?? {}) as Record<string, unknown>))
    if (files && typeof files === 'object') memos.set(id, files as SyncFiles);
  const stamps = new Map<string, readonly [number, number, string]>();
  for (const [path, s] of Object.entries((o.stamps ?? {}) as Record<string, unknown>))
    if (Array.isArray(s) && s.length === 3) stamps.set(path, s as [number, number, string]);
  return { server, memos, stamps };
}
