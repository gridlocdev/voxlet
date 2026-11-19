/**
 * The memo folder's files over HTTP (PRD §19), for the page's NasStore: the same calls the desktop app's main
 * process answers, as the same plain results. Every path is confined to the folder, symlinks included.
 */
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import type http from 'node:http';
import path from 'node:path';
import { FolderError, LOCK_FILE, TEMP_FILE, folderResult, type FolderStore } from '@voxlet/node-files';
import type { NativeFiles, NativeResult } from '@voxlet/ui';
import {
  ApiError,
  SECURITY_HEADERS,
  byteRange,
  header,
  readBody,
  readJson,
  sendJson,
  stringField,
} from './http.ts';

/** The HTTP status for a refused call. */
const STATUS: Record<string, number> = {
  changed: 412,
  deleted: 412,
  exists: 412,
  'not-found': 404,
  outside: 403,
  busy: 423,
  missing: 503,
  failed: 500,
};

export function sendResult(res: http.ServerResponse, result: NativeResult<unknown>): void {
  if (result.ok) sendJson(res, 200, { ok: true, value: result.value ?? null });
  else {
    if (result.code === 'failed') console.error('A file call failed:', result.message);
    sendJson(res, STATUS[result.code] ?? 500, result);
  }
}

/** The ETag's version: `"<sha256>"`, any `W/` dropped (a proxy that compressed the reply weakens it). */
function etagVersion(value: string | null): string | undefined {
  if (value === null) return undefined;
  return value.trim().replace(/^W\//, '').replaceAll('"', '');
}

export class Files {
  readonly store: FolderStore;
  #realRoot: string | null = null;

  constructor(store: FolderStore) {
    this.store = store;
  }

  /**
   * The absolute path for a folder path, refused when it leaves the folder: `..`, an absolute path, or a symlink
   * (the path itself or a folder on the way) that points outside. Lock and temp files are the server's own.
   */
  async confine(rel: string): Promise<string> {
    if (rel.includes('\0')) throw new FolderError('outside', 'That path isn’t in the memo folder.');
    const name = path.posix.basename(rel);
    if (LOCK_FILE.test(name) || TEMP_FILE.test(name))
      throw new FolderError('outside', `“${name}” is the server’s own file.`);
    const full = this.store.resolve(rel);
    this.#realRoot ??= await realpath(this.store.root).catch(() => this.store.root);
    for (let probe = full; ; probe = path.dirname(probe)) {
      const real = await realpath(probe).catch(() => null);
      if (real !== null) {
        const inside = path.relative(this.#realRoot, real);
        if (inside.startsWith('..') || path.isAbsolute(inside))
          throw new FolderError('outside', `“${rel}” isn’t in the memo folder.`);
        return full;
      }
      if (path.dirname(probe) === probe) return full;
    }
  }

  /** The calls the page's store makes, each confined first. */
  readonly calls: NativeFiles = {
    list: (dir) => folderResult(async () => (await this.confine(dir), this.store.list(dir))),
    read: (p) => folderResult(async () => (await this.confine(p), this.store.read(p))),
    write: (p, bytes, opts) =>
      folderResult(async () => (await this.confine(p), this.store.write(p, bytes, opts))),
    move: (from, to) =>
      folderResult(async () => {
        await this.confine(from);
        await this.confine(to);
        await this.store.move(from, to);
      }),
    remove: (p) => folderResult(async () => (await this.confine(p), this.store.remove(p))),
    makeDir: (p) => folderResult(async () => (await this.confine(p), this.store.makeDir(p))),
    removeDir: (p) => folderResult(async () => (await this.confine(p), this.store.removeDir(p))),
  };

  /** Answers `/api/list`, `/api/files/…`, `/api/dirs/…` and `/api/move`; false when the route is another's. */
  async route(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
    maxBytes: number,
  ): Promise<boolean> {
    const method = req.method ?? 'GET';
    const p = url.pathname;
    if (p === '/api/list' && method === 'GET') {
      sendResult(res, await this.calls.list(url.searchParams.get('dir') ?? ''));
      return true;
    }
    if (p === '/api/move' && method === 'POST') {
      const body = await readJson(req);
      sendResult(res, await this.calls.move(stringField(body, 'from'), stringField(body, 'to')));
      return true;
    }
    const files = pathAfter(p, '/api/files/');
    if (files !== null) {
      if (method === 'GET' || method === 'HEAD') await this.#get(req, res, files, method === 'HEAD');
      else if (method === 'PUT') {
        const bytes = await readBody(req, maxBytes);
        const expected = etagVersion(header(req, 'if-match'));
        const create = header(req, 'if-none-match')?.trim() === '*';
        sendResult(
          res,
          await this.calls.write(files, new Uint8Array(bytes), {
            ...(expected !== undefined ? { expected } : {}),
            ...(create ? { create } : {}),
          }),
        );
      } else if (method === 'DELETE') sendResult(res, await this.calls.remove(files));
      else throw new ApiError(405, 'Method not allowed');
      return true;
    }
    const dirs = pathAfter(p, '/api/dirs/');
    if (dirs !== null) {
      if (method === 'PUT') sendResult(res, await this.calls.makeDir(dirs));
      else if (method === 'DELETE') sendResult(res, await this.calls.removeDir(dirs));
      else throw new ApiError(405, 'Method not allowed');
      return true;
    }
    return false;
  }

  /**
   * A file's bytes with its version as the ETag. A `Range` request (an audio element seeking) streams that part
   * from disk without reading the whole file.
   */
  async #get(req: http.IncomingMessage, res: http.ServerResponse, rel: string, head: boolean): Promise<void> {
    let full: string;
    try {
      full = await this.confine(rel);
    } catch (e) {
      return sendResult(res, await folderResult(() => Promise.reject(e)));
    }
    const range = header(req, 'range');
    if (range !== null) {
      const s = await stat(full).catch(() => null);
      if (!s?.isFile()) return sendResult(res, await this.calls.read(rel));
      const want = byteRange(range, s.size);
      if (want === 'unsatisfiable') {
        res.writeHead(416, { 'Content-Range': `bytes */${s.size}`, ...SECURITY_HEADERS });
        return void res.end();
      }
      if (want !== null) {
        res.writeHead(206, {
          'Content-Type': contentType(rel),
          'Content-Length': want.end - want.start + 1,
          'Content-Range': `bytes ${want.start}-${want.end}/${s.size}`,
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-store',
          ...SECURITY_HEADERS,
        });
        if (head) return void res.end();
        createReadStream(full, { start: want.start, end: want.end }).pipe(res);
        return;
      }
    }
    const result = await this.calls.read(rel);
    if (!result.ok) return sendResult(res, result);
    const { bytes, version } = result.value;
    res.writeHead(200, {
      'Content-Type': contentType(rel),
      'Content-Length': bytes.length,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
      ETag: `"${version}"`,
      ...SECURITY_HEADERS,
    });
    res.end(head ? undefined : bytes);
  }
}

/** The folder path after a route's prefix, decoded; null for another route. */
function pathAfter(pathname: string, prefix: string): string | null {
  if (!pathname.startsWith(prefix)) return null;
  try {
    return decodeURIComponent(pathname.slice(prefix.length));
  } catch {
    throw new ApiError(400, 'Bad path');
  }
}

const AUDIO: Record<string, string> = {
  '.webm': 'audio/webm',
  '.m4a': 'audio/mp4',
  '.mp4': 'audio/mp4',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.json': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
};

/** Audio types, so a link to a memo plays in the browser; anything else is plain bytes. */
function contentType(rel: string): string {
  return AUDIO[path.posix.extname(rel).toLowerCase()] ?? 'application/octet-stream';
}
