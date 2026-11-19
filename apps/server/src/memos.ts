/**
 * The memo calls of the NAS server (PRD §19): the list, the manifest sync reads (§12), and rename, move, trash and
 * recover, run by the same engine and Library as the app, over the server's folder.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type http from 'node:http';
import { readMetadata, type Memo, type TrashItem } from '@voxlet/core';
import { Library, MemoChanged, NativeStore, decodeText } from '@voxlet/ui';
import type { Files } from './files.ts';
import { ApiError, readJson, sendJson, stringField } from './http.ts';

/** One memo in `GET /api/manifest`: its files and their versions (§3.5). */
export interface ManifestMemo {
  readonly id: string;
  readonly folder: string;
  readonly title: string;
  /** Path → SHA-256 of the bytes. */
  readonly files: Readonly<Record<string, string>>;
}

/** A memo deleted on the server: in its trash, with when. */
export interface Tombstone {
  readonly id: string;
  readonly deletedAt: string;
}

const MEMO_ACTION = /^\/api\/memos\/([^/]+)\/(rename|move|trash|recover|transcribe)$/;

export class Memos {
  readonly #files: Files;
  readonly #library: Library;
  readonly #now: () => Date;
  /** Versions by absolute path, with the stat they were taken at: an unchanged file isn't hashed again. */
  readonly #versions = new Map<string, { stamp: string; version: string }>();

  constructor(files: Files, now: () => Date = () => new Date()) {
    this.#files = files;
    this.#now = now;
    this.#library = new Library(new NativeStore(files.calls, files.store.name, files.store.root));
  }

  /** Answers `/api/memos…`, `/api/manifest` and `/api/jobs/…`; false when the route is another's. */
  async route(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<boolean> {
    const method = req.method ?? 'GET';
    const p = url.pathname;
    if (p === '/api/memos' && method === 'GET') {
      await this.#library.refresh();
      sendJson(res, 200, this.#library.memos.peek().map(listed));
      return true;
    }
    if (p === '/api/manifest' && method === 'GET') {
      sendJson(res, 200, await this.manifest());
      return true;
    }
    if (p.startsWith('/api/jobs/') && method === 'GET') throw new ApiError(404, 'There is no such job.');
    const action = MEMO_ACTION.exec(p);
    if (!action || method !== 'POST') return false;
    const id = decodeURIComponent(action[1]!);
    const body = await readJson(req);
    await this.#library.refresh();
    try {
      switch (action[2] ?? '') {
        case 'rename': {
          const key = await this.#library.rename(this.#memo(id), stringField(body, 'title'), {
            now: this.#now(),
            force: body.force === true,
          });
          sendJson(res, 200, listed(this.#library.find(key)!));
          return true;
        }
        case 'move': {
          await this.#library.move(this.#memo(id), stringField(body, 'folder'), {
            now: this.#now(),
            force: body.force === true,
          });
          sendJson(res, 200, listed(this.#memo(id)));
          return true;
        }
        case 'trash': {
          const item = await this.#library.trash(this.#memo(id), this.#now());
          sendJson(res, 200, { deletedAt: item.deletedAt });
          return true;
        }
        case 'recover': {
          const item = await this.#trashed(id);
          const key = await this.#library.recover(item);
          sendJson(res, 200, listed(this.#library.find(key)!));
          return true;
        }
        default:
          throw new ApiError(501, 'Transcription isn’t set up on this server.');
      }
    } catch (e) {
      if (e instanceof MemoChanged) throw new ApiError(409, e.message);
      throw e;
    }
  }

  #memo(id: string): Memo {
    const memo = this.#library.memos.peek().find((m) => m.id === id || m.key === id);
    if (!memo) throw new ApiError(404, 'There is no memo with that id.');
    return memo;
  }

  /** The trashed memo with this id. */
  async #trashed(id: string): Promise<TrashItem> {
    for (const { item, id: trashedId } of await this.#trash()) if (trashedId === id) return item;
    throw new ApiError(404, 'There is no deleted memo with that id.');
  }

  /** Every trashed memo, with the id its metadata gives (null when it has none). */
  async #trash(): Promise<{ item: TrashItem; id: string | null }[]> {
    const store = this.#library.store;
    const items = await this.#library.trashed(this.#now());
    return Promise.all(
      items.map(async (item) => {
        const meta = item.paths.find((p) => p.endsWith('.json') && p !== item.infoPath);
        if (!meta) return { item, id: null };
        const text = await store.read(meta).then(
          (d) => decodeText(d.bytes),
          () => null,
        );
        const read = text === null ? null : readMetadata(text);
        return { item, id: read?.kind === 'ok' ? read.meta.id : null };
      }),
    );
  }

  /** `GET /api/manifest`: every memo with an id, its files and their versions, and the deleted ones (§12). */
  async manifest(): Promise<{ memos: ManifestMemo[]; tombstones: Tombstone[] }> {
    await this.#library.refresh();
    const memos: ManifestMemo[] = [];
    for (const m of this.#library.memos.peek()) {
      if (m.id === null) continue;
      const files: Record<string, string> = {};
      for (const p of [m.audioPath, m.metaPath, m.transcriptPath])
        if (p !== null) files[p] = await this.#version(p);
      memos.push({ id: m.id, folder: m.folder, title: m.title, files });
    }
    const tombstones = (await this.#trash()).flatMap(({ item, id }) =>
      id === null ? [] : [{ id, deletedAt: item.deletedAt }],
    );
    return { memos, tombstones };
  }

  /** A file's version, hashed as it streams, and kept while its size, inode and times stay the same. */
  async #version(rel: string): Promise<string> {
    const full = await this.#files.confine(rel);
    const s = await stat(full, { bigint: true });
    const stamp = `${s.size}:${s.ino}:${s.mtimeNs}:${s.ctimeNs}`;
    const known = this.#versions.get(full);
    if (known?.stamp === stamp) return known.version;
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(full)) hash.update(chunk as Buffer);
    const version = hash.digest('hex');
    if (this.#versions.size >= 4096) this.#versions.delete(this.#versions.keys().next().value!);
    this.#versions.set(full, { stamp, version });
    return version;
  }
}

/** A memo as `GET /api/memos` lists it. */
function listed(m: Memo) {
  return {
    id: m.id,
    key: m.key,
    folder: m.folder,
    title: m.title,
    created: m.created,
    durationMs: m.durationMs,
    audioPath: m.audioPath,
    metaPath: m.metaPath,
    transcriptPath: m.transcriptPath,
    status: m.status,
  };
}
