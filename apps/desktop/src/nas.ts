/**
 * The page's calls to a NAS server it syncs with (PRD §12), made here because the page's own fetch would need the
 * server to allow the app's origin. Only `/api/` on http or https is reachable this way, and the answer comes back
 * whole.
 */

export interface NasRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: readonly (readonly [string, string])[];
  readonly body: Uint8Array | string | null;
}

export interface NasReply {
  readonly status: number;
  readonly headers: readonly (readonly [string, string])[];
  readonly body: Uint8Array;
}

const METHODS = new Set(['GET', 'PUT', 'POST', 'DELETE']);
/** As long as the page waits for an upload of a long recording. */
const NAS_MS = 10 * 60_000;

/** The request, when it is one the page may make; null otherwise. */
export function nasRequest(raw: unknown): NasRequest | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.url !== 'string' || typeof r.method !== 'string' || !METHODS.has(r.method)) return null;
  let url: URL;
  try {
    url = new URL(r.url);
  } catch {
    return null;
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.pathname.includes('/api/')) return null;
  if (url.username || url.password) return null;
  const headers = Array.isArray(r.headers) ? r.headers : [];
  if (!headers.every((h) => Array.isArray(h) && h.length === 2 && h.every((v) => typeof v === 'string')))
    return null;
  const body = r.body ?? null;
  if (body !== null && typeof body !== 'string' && !(body instanceof Uint8Array)) return null;
  return { url: url.href, method: r.method, headers: headers as [string, string][], body };
}

export async function nasFetch(raw: unknown): Promise<NasReply> {
  const req = nasRequest(raw);
  if (!req) throw new Error('Voxlet only syncs with a NAS server’s /api.');
  const res = await fetch(req.url, {
    method: req.method,
    headers: req.headers.map(([k, v]): [string, string] => [k, v]),
    body: req.body as Uint8Array<ArrayBuffer> | string | null,
    redirect: 'error',
    signal: AbortSignal.timeout(NAS_MS),
  });
  return {
    status: res.status,
    headers: [...res.headers],
    body: new Uint8Array(await res.arrayBuffer()),
  };
}
