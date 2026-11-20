/**
 * The memo folder on a Voxlet NAS server (PRD §19), for the page the server serves. The server answers each call
 * the way the desktop app's main process does (a NativeResult), over its file API; audio comes back as bytes with
 * its version in the ETag.
 */
import { unwrap, type NativeResult } from './nativeStore.ts';
import type { Manifest, SyncRemote } from '../sync/sync.ts';
import type { Entry, FileData, WriteOptions } from './store.ts';

/** How the store reaches the server: the page's `fetch`, or the desktop app's bridge (no CORS there). */
export type NasFetch = (url: string, init: RequestInit) => Promise<Response>;

/** What `GET /api/info` says about the server. */
export interface NasInfo {
  readonly app: 'voxlet';
  readonly version: string;
  /** The memo folder's name. */
  readonly name: string;
  /** Every other `/api` call needs `Authorization: Bearer <token>`. */
  readonly auth: boolean;
  /** Transcription is set up on the server (§15). */
  readonly transcribe: boolean;
}

/** Reads and small calls; a server that dropped off answers nothing. */
const CALL_MS = 60_000;
/** Saving a long recording to a slow NAS. */
const UPLOAD_MS = 10 * 60_000;
const TOKEN_KEY = 'voxlet.nasToken';

/** The NAS server marks the page it serves, so the page knows its folder is there and not in the browser. */
export function servedByNas(doc: Document = document): boolean {
  return doc.querySelector('meta[name="voxlet-server"]') !== null;
}

/** The token this browser keeps for the server, if any. */
export function savedNasToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function saveNasToken(token: string | null): void {
  try {
    if (token === null) localStorage.removeItem(TOKEN_KEY);
    else localStorage.setItem(TOKEN_KEY, token);
  } catch (e) {
    console.warn('Couldn’t keep the server’s token:', e);
  }
}

/** The server's `/api/info`, which needs no token. */
export async function nasInfo(base = './'): Promise<NasInfo> {
  const res = await fetch(new URL('api/info', new URL(base, location.href)), {
    signal: AbortSignal.timeout(CALL_MS),
  });
  if (!res.ok) throw new Error(`The server answered ${res.status}.`);
  return (await res.json()) as NasInfo;
}

/** A transcription job on the server (§15). */
export interface NasJob {
  readonly id: string;
  readonly memo: string;
  readonly state: 'waiting' | 'running' | 'done' | 'failed' | 'cancelled';
  readonly progress: number;
  readonly error: string | null;
}

/** A token the server refused. */
export class NasAuthError extends Error {
  constructor() {
    super('The server didn’t accept the token. Reload the page to enter it again.');
    this.name = 'NasAuthError';
  }
}

/** Each segment escaped. A URL resolves `.` and `..` segments away, so those are refused here, as the server would. */
function encodePath(path: string): string {
  const segments = path.split('/');
  if (segments.some((s) => s === '.' || s === '..')) throw new Error(`“${path}” isn’t in the memo folder.`);
  return segments.map(encodeURIComponent).join('/');
}

export class NasStore implements SyncRemote {
  readonly kind = 'nas' as const;
  readonly isPrivate = false;
  readonly name: string;
  readonly #base: URL;
  readonly #token: string | null;
  readonly #fetch: NasFetch;

  /** `base` is where the server serves the page, so a reverse proxy's sub-path works. */
  constructor(
    name: string,
    token: string | null,
    base: string | URL = new URL('./', location.href),
    fetcher: NasFetch = (url, init) => fetch(url, { ...init, signal: init.signal ?? null }),
  ) {
    this.name = name;
    this.#token = token;
    this.#base = new URL('api/', base);
    this.#fetch = fetcher;
  }

  async #call(path: string, init: RequestInit, timeout = CALL_MS): Promise<Response> {
    const headers = new Headers(init.headers);
    if (this.#token !== null) headers.set('Authorization', `Bearer ${this.#token}`);
    const res = await this.#fetch(String(new URL(path, this.#base)), {
      ...init,
      headers,
      signal: AbortSignal.timeout(timeout),
    });
    if (res.status === 401) {
      // Forgotten, so a reload asks for it again.
      saveNasToken(null);
      throw new NasAuthError();
    }
    return res;
  }

  async #result<T>(res: Response, path: string): Promise<T> {
    const type = res.headers.get('Content-Type') ?? '';
    if (!type.startsWith('application/json')) throw new Error(`The server answered ${res.status}.`);
    return unwrap((await res.json()) as NativeResult<T>, path);
  }

  async list(dir: string): Promise<Entry[]> {
    const res = await this.#call(`list?dir=${encodeURIComponent(dir)}`, { method: 'GET' });
    return this.#result<Entry[]>(res, dir);
  }

  async read(path: string): Promise<FileData> {
    const res = await this.#call(`files/${encodePath(path)}`, { method: 'GET', cache: 'no-store' });
    if (!res.ok) return this.#result<FileData>(res, path);
    const version = (res.headers.get('ETag') ?? '').replace(/^W\//, '').replaceAll('"', '');
    return { bytes: new Uint8Array(await res.arrayBuffer()), version };
  }

  async write(path: string, bytes: Uint8Array, opts: WriteOptions = {}): Promise<string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/octet-stream' };
    if (opts.expected !== undefined) headers['If-Match'] = `"${opts.expected}"`;
    if (opts.create) headers['If-None-Match'] = '*';
    const res = await this.#call(
      `files/${encodePath(path)}`,
      { method: 'PUT', headers, body: bytes as Uint8Array<ArrayBuffer> },
      UPLOAD_MS,
    );
    return this.#result<string>(res, path);
  }

  async move(from: string, to: string): Promise<void> {
    const res = await this.#call('move', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to }),
    });
    await this.#result<null>(res, from);
  }

  async remove(path: string): Promise<void> {
    await this.#result<null>(await this.#call(`files/${encodePath(path)}`, { method: 'DELETE' }), path);
  }

  async makeDir(path: string): Promise<void> {
    await this.#result<null>(await this.#call(`dirs/${encodePath(path)}`, { method: 'PUT' }), path);
  }

  async removeDir(path: string): Promise<void> {
    await this.#result<null>(await this.#call(`dirs/${encodePath(path)}`, { method: 'DELETE' }), path);
  }

  /** Every memo on the server with its files' versions (§12). */
  async manifest(): Promise<Manifest> {
    const res = await this.#call('manifest', { method: 'GET', cache: 'no-store' });
    if (!res.ok) throw new Error(`The server answered ${res.status}.`);
    return (await res.json()) as Manifest;
  }

  /** Moves a memo to the server's trash by its id. */
  async trashMemo(id: string): Promise<void> {
    const res = await this.#call(`memos/${encodeURIComponent(id)}/trash`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    if (!res.ok && res.status !== 404) throw new Error(`The server answered ${res.status}.`);
  }

  /** Queues a memo for transcription on the server (§15). */
  async startTranscribe(id: string): Promise<NasJob> {
    const res = await this.#call(`memos/${encodeURIComponent(id)}/transcribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    return this.#job(res);
  }

  async job(id: string): Promise<NasJob> {
    return this.#job(
      await this.#call(`jobs/${encodeURIComponent(id)}`, { method: 'GET', cache: 'no-store' }),
    );
  }

  async cancelJob(id: string): Promise<NasJob> {
    return this.#job(await this.#call(`jobs/${encodeURIComponent(id)}`, { method: 'DELETE' }));
  }

  async #job(res: Response): Promise<NasJob> {
    const body = (await res.json().catch(() => null)) as (NasJob & { error?: string }) | null;
    if (!res.ok) throw new Error(body?.error ?? `The server answered ${res.status}.`);
    return body!;
  }
}
