/** Who the NAS server answers (PRD §19): the `Host` check, the token, and where it may listen without one. */
import { timingSafeEqual } from 'node:crypto';
import type http from 'node:http';
import { isIP } from 'node:net';

/** `VOXLET_HOSTS` (`nas.lan, memos.example.com`) as lowercase host names. */
export function parseHosts(spec: string | undefined): string[] {
  return (spec ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase().replace(/:\d+$/, ''))
    .filter(Boolean);
}

/**
 * Is this `Host` one the server answers? IP addresses, `localhost` and the names in `VOXLET_HOSTS`; anything else
 * gets 421, which stops a web page on another site reaching the server through DNS rebinding.
 */
export function hostAllowed(hostHeader: string | undefined, allowed: readonly string[]): boolean {
  if (!hostHeader) return false;
  let hostname: string;
  try {
    hostname = new URL(`http://${hostHeader}`).hostname.toLowerCase();
  } catch {
    return false;
  }
  const bare = hostname.replace(/^\[|\]$/g, '');
  if (isIP(bare) !== 0) return true;
  if (bare === 'localhost' || bare.endsWith('.localhost')) return true;
  return allowed.includes(bare);
}

/** Is a bind address reachable only from this machine? */
export function isLoopbackHost(host: string): boolean {
  const bare = host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (bare === 'localhost' || bare === '::1') return true;
  return isIP(bare) === 4 && bare.startsWith('127.');
}

/**
 * Why the server mustn't start on this address with no token, or null when it may: anyone on the network could
 * read and delete every memo. `noAuth` is for a reverse proxy in front that asks for a login itself.
 */
export function bindAuthProblem(host: string, token: string | null, noAuth: boolean): string | null {
  if (token !== null || noAuth || isLoopbackHost(host)) return null;
  return (
    `Refusing to listen on ${host || 'all addresses'} without VOXLET_TOKEN: anyone on the network could read ` +
    'and delete your memos. Set VOXLET_TOKEN to a long random secret, listen on VOXLET_HOST=127.0.0.1, or set ' +
    'VOXLET_NO_AUTH=1 if a reverse proxy in front already asks for a login.'
  );
}

/** Does the request carry the token (when there is one)? */
export function authorized(req: http.IncomingMessage, token: string | null): boolean {
  if (token === null) return true;
  const got = req.headers.authorization?.replace(/^Bearer\s+/i, '') ?? '';
  const a = Buffer.from(got);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}
