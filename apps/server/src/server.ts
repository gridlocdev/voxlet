/**
 * The Voxlet NAS server (PRD §19): `node:http`, no framework. It serves the built web client and `/api` over one
 * memo folder. The page it serves is marked, so the client opens the server's folder instead of the browser's.
 */
import { readFile, stat } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FolderStore, type WhisperTools } from '@voxlet/node-files';
import { Files } from './files.ts';
import { authorized, hostAllowed } from './guard.ts';
import { ApiError, SECURITY_HEADERS, sendJson } from './http.ts';
import { Memos } from './memos.ts';

/** 1 GB per file (§19). */
export const MAX_UPLOAD_BYTES = 1024 ** 3;

export interface ServerOptions {
  /** The memo folder. */
  readonly dir: string;
  /** The built web client (`apps/web/dist`); null serves the API only. */
  readonly staticDir: string | null;
  /** When set, every `/api` call but `/api/info` needs `Authorization: Bearer <token>`. */
  readonly token: string | null;
  /** Host names answered besides IP addresses and localhost (`VOXLET_HOSTS`). */
  readonly allowedHosts: readonly string[];
  readonly version: string;
  readonly maxBytes?: number;
  readonly now?: () => Date;
  /** whisper-cli, ffmpeg and a model, when the server can transcribe (§15). */
  readonly whisper?: WhisperTools | null;
}

/** The web client beside the bundle (`apps/server/out` → `apps/web/dist`). */
export function defaultStaticDir(moduleUrl: string): string {
  return path.resolve(path.dirname(fileURLToPath(moduleUrl)), '../../web/dist');
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.map': 'application/json',
};

/** Tells the page it was served by the NAS server. */
export const SERVER_MARK = '<meta name="voxlet-server" content="1">';

export function createServer(opts: ServerOptions): http.Server {
  const files = new Files(new FolderStore(opts.dir));
  const memos = new Memos(files, opts.now, opts.whisper ?? null);
  const maxBytes = opts.maxBytes ?? MAX_UPLOAD_BYTES;
  return http.createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      const status = e instanceof ApiError ? e.status : 500;
      if (status === 500) console.error(e);
      if (!res.headersSent)
        sendJson(res, status, { error: e instanceof Error && status !== 500 ? e.message : 'Server error' });
      else res.end();
    });
  });

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!hostAllowed(req.headers.host, opts.allowedHosts))
      throw new ApiError(421, 'Unknown host: add it to VOXLET_HOSTS.');
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname.startsWith('/api/')) {
      // /api/info needs no token: it is how the page learns that one is needed.
      if (req.method === 'GET' && url.pathname === '/api/info')
        return sendJson(res, 200, {
          app: 'voxlet',
          version: opts.version,
          name: files.store.name,
          auth: opts.token !== null,
          transcribe: memos.whisper !== null,
        });
      if (!authorized(req, opts.token)) throw new ApiError(401, 'Unauthorized');
      if (await files.route(req, res, url, maxBytes)) return;
      if (await memos.route(req, res, url)) return;
      throw new ApiError(404, 'Not found');
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new ApiError(405, 'Method not allowed');
    if (!opts.staticDir) throw new ApiError(404, 'Not found');
    return serveStatic(res, opts.staticDir, url.pathname, req.method === 'HEAD');
  }
}

async function serveStatic(
  res: http.ServerResponse,
  root: string,
  pathname: string,
  head: boolean,
): Promise<void> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    throw new ApiError(400, 'Bad path');
  }
  const base = path.resolve(root);
  let file = path.resolve(base, decoded.replace(/^\/+/, '') || 'index.html');
  if (file !== base && !file.startsWith(base + path.sep)) throw new ApiError(403, 'Forbidden');
  let s = await stat(file).catch(() => null);
  if (!s || s.isDirectory()) {
    file = path.join(base, 'index.html');
    s = await stat(file).catch(() => null);
    if (!s) throw new ApiError(404, 'The web client isn’t built: run `just build-web`.');
  }
  const ext = path.extname(file);
  const hashed = path.relative(base, file).split(path.sep)[0] === 'assets';
  let body = await readFile(file);
  if (ext === '.html') body = Buffer.from(body.toString('utf8').replace('<head>', `<head>${SERVER_MARK}`));
  res.writeHead(200, {
    'Content-Type': MIME[ext] ?? 'application/octet-stream',
    'Content-Length': body.length,
    'Cache-Control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
    ...SECURITY_HEADERS,
  });
  res.end(head ? undefined : body);
}
