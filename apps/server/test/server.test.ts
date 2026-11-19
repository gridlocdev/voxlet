// The NAS server (PRD §19) on a throwaway folder: the page's NasStore keeps the store contract through it, the
// engine works over it, and it refuses what it must.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ConflictError,
  Library,
  NasAuthError,
  NasStore,
  NotFoundError,
  decodeText,
  encodeText,
  versionOf,
  type Recording,
} from '@voxlet/ui';
import { byteRange, bindAuthProblem, createServer, hostAllowed } from '../src/index.ts';

const temp = mkdtempSync(path.join(tmpdir(), 'voxlet-server-'));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
let folders = 0;
const NOW = new Date('2026-11-19T15:00:00Z');

let dir: string;
let base: string;
let close: () => Promise<void>;

async function serve(options: { token?: string; maxBytes?: number; staticDir?: string } = {}) {
  dir = path.join(temp, `folder ${++folders}`, 'Memos');
  mkdirSync(dir, { recursive: true });
  const server = createServer({
    dir,
    staticDir: options.staticDir ?? null,
    token: options.token ?? null,
    allowedHosts: [],
    version: '1.0.0',
    now: () => NOW,
    ...(options.maxBytes ? { maxBytes: options.maxBytes } : {}),
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  close = () => new Promise((r) => server.close(() => r()));
}

afterEach(async () => {
  await close();
});

describe('NasStore keeps the store contract over the server (§19)', () => {
  let store: NasStore;
  beforeEach(async () => {
    await serve();
    store = new NasStore('Memos', null, base);
  });
  const text = async (p: string) => decodeText((await store.read(p)).bytes);
  const reason = (p: Promise<unknown>) =>
    p.then(
      () => 'no error',
      (e: unknown) => (e instanceof ConflictError ? e.reason : String(e)),
    );

  it('reads back what it wrote, with the SHA-256 as the version, and lists folder paths', async () => {
    const version = await store.write('.voxlet/trash.json', encodeText('hello'));
    expect(version).toBe(await versionOf(encodeText('hello')));
    expect(await store.read('.voxlet/trash.json')).toMatchObject({ version });
    expect((await store.list('')).map((e) => [e.path, e.kind])).toEqual([['.voxlet', 'dir']]);
    expect((await store.list('.voxlet')).map((e) => [e.path, e.size])).toEqual([['.voxlet/trash.json', 5]]);
    expect(await store.list('missing')).toEqual([]);
  });

  it('refuses a stale save, a save over a deleted file and a create over an existing one', async () => {
    const first = await store.write('a b.json', encodeText('one'));
    await store.write('a b.json', encodeText('two'));
    expect(await reason(store.write('a b.json', encodeText('mine'), { expected: first }))).toBe('changed');
    expect(await reason(store.write('a b.json', encodeText('new'), { create: true }))).toBe('exists');
    const second = await store.write('a b.json', encodeText('three'), {
      expected: await versionOf(encodeText('two')),
    });
    await store.remove('a b.json');
    expect(await reason(store.write('a b.json', encodeText('mine'), { expected: second }))).toBe('deleted');
    await expect(store.read('a b.json')).rejects.toBeInstanceOf(NotFoundError);
    await expect(store.remove('a b.json')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('moves files, refuses a taken name, and makes and removes folders', async () => {
    await store.write('a.json', encodeText('a'));
    await store.write('b.json', encodeText('b'));
    await store.move('a.json', 'Wörk/a.json');
    expect(await text('Wörk/a.json')).toBe('a');
    expect(await reason(store.move('b.json', 'Wörk/a.json'))).toBe('exists');
    await store.makeDir('Empty');
    expect(await reason(store.makeDir('Empty'))).toBe('exists');
    await store.removeDir('Empty');
    await expect(store.removeDir('Wörk')).rejects.toThrow('isn’t empty');
  });
});

describe('the server’s folder (§19)', () => {
  const recording = (at: string): Recording => ({
    bytes: Uint8Array.from([1, 2, 3]),
    mime: 'audio/mp4',
    startedAt: new Date(at),
    durationMs: 4200,
    peaks: '',
  });
  const call = (p: string, init: RequestInit = {}) => fetch(new URL(p, base), init);
  const post = (p: string, body: unknown) =>
    call(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  it('runs the engine through the page’s store, and renames, moves, trashes and recovers by id', async () => {
    await serve();
    const library = new Library(new NasStore('Memos', null, base));
    const key = await library.save(recording('2026-11-19T14:32:01Z'), { timeZone: 'UTC', random: 1 });
    expect(readdirSync(dir).sort()).toEqual([
      '2026-11-19 1432 New Recording.json',
      '2026-11-19 1432 New Recording.m4a',
    ]);
    const id = library.find(key)!.id!;

    const listed = (await (await call('api/memos')).json()) as { id: string; title: string }[];
    expect(listed).toMatchObject([{ id, title: 'New Recording' }]);
    expect(await (await post(`api/memos/${id}/rename`, { title: 'Kitchen idea' })).json()).toMatchObject({
      title: 'Kitchen idea',
    });
    expect(await (await post(`api/memos/${id}/move`, { folder: 'Ideas' })).json()).toMatchObject({
      folder: 'Ideas',
    });
    expect(readdirSync(path.join(dir, 'Ideas')).sort()).toEqual([
      '2026-11-19 1432 Kitchen idea.json',
      '2026-11-19 1432 Kitchen idea.m4a',
    ]);

    const manifest = (await (await call('api/manifest')).json()) as {
      memos: { id: string; files: Record<string, string> }[];
    };
    expect(manifest.memos[0]!.files['Ideas/2026-11-19 1432 Kitchen idea.m4a']).toBe(
      await versionOf(Uint8Array.from([1, 2, 3])),
    );
    expect((await post(`api/memos/${id}/trash`, {})).status).toBe(200);
    expect(await (await call('api/manifest')).json()).toEqual({
      memos: [],
      tombstones: [{ id, deletedAt: NOW.toISOString() }],
    });
    expect(await (await post(`api/memos/${id}/recover`, {})).json()).toMatchObject({ title: 'Kitchen idea' });
    expect((await post('api/memos/m_nope/trash', {})).status).toBe(404);
    expect((await post(`api/memos/${id}/transcribe`, {})).status).toBe(501);
  });

  it('serves part of a file for a Range request, so audio seeks', async () => {
    await serve();
    writeFileSync(path.join(dir, 'a.webm'), 'abcdefghij');
    const res = await call('api/files/a.webm', { headers: { Range: 'bytes=2-4' } });
    expect(res.status).toBe(206);
    expect(res.headers.get('Content-Range')).toBe('bytes 2-4/10');
    expect(res.headers.get('Content-Type')).toBe('audio/webm');
    expect(await res.text()).toBe('cde');
    expect((await call('api/files/a.webm', { headers: { Range: 'bytes=20-' } })).status).toBe(416);
    expect(byteRange('bytes=-3', 10)).toEqual({ start: 7, end: 9 });
  });

  it('keeps every path inside the folder, symlinks included', async () => {
    await serve();
    const outside = path.join(temp, `outside ${folders}`);
    mkdirSync(outside);
    writeFileSync(path.join(outside, 'secret.txt'), 'secret');
    symlinkSync(outside, path.join(dir, 'Link'));
    const store = new NasStore('Memos', null, base);
    await expect(store.read('Link/secret.txt')).rejects.toThrow('isn’t in the memo folder');
    await expect(store.write('Link/new.json', encodeText('x'))).rejects.toThrow('isn’t in the memo folder');
    await expect(store.read('../secret.txt')).rejects.toThrow('isn’t in the memo folder');
    expect((await call('api/files/%2e%2e%2Fsecret.txt')).status).toBe(403);
    await expect(store.write('.a.json.lock', encodeText('x'))).rejects.toThrow('the server’s own file');
  });

  it('caps uploads', async () => {
    await serve({ maxBytes: 4 });
    const res = await call('api/files/big.webm', { method: 'PUT', body: 'too big' });
    expect(res.status).toBe(413);
  });

  it('asks for the token on every call but /api/info, and the page forgets one it refuses', async () => {
    await serve({ token: 'sesame' });
    expect(await (await call('api/info')).json()).toEqual({
      app: 'voxlet',
      version: '1.0.0',
      name: 'Memos',
      auth: true,
      transcribe: false,
    });
    expect((await call('api/memos')).status).toBe(401);
    await expect(new NasStore('Memos', 'wrong', base).list('')).rejects.toBeInstanceOf(NasAuthError);
    expect(await new NasStore('Memos', 'sesame', base).list('')).toEqual([]);
  });

  it('marks the page it serves', async () => {
    const web = path.join(temp, `web ${folders}`);
    mkdirSync(web);
    writeFileSync(
      path.join(web, 'index.html'),
      '<!doctype html><html><head><title>Voxlet</title></head></html>',
    );
    await serve({ staticDir: web });
    expect(await (await call('folder/anything')).text()).toContain('<meta name="voxlet-server" content="1">');
  });
});

describe('who the server answers (§19)', () => {
  it('answers IP addresses, localhost and the named hosts only', () => {
    expect(hostAllowed('127.0.0.1:8812', [])).toBe(true);
    expect(hostAllowed('[::1]:8812', [])).toBe(true);
    expect(hostAllowed('localhost:8812', [])).toBe(true);
    expect(hostAllowed('evil.example.com', [])).toBe(false);
    expect(hostAllowed('nas.lan:8812', ['nas.lan'])).toBe(true);
    expect(hostAllowed(undefined, [])).toBe(false);
  });

  it('won’t listen on the network without a token', () => {
    expect(bindAuthProblem('0.0.0.0', null, false)).toMatch(/VOXLET_TOKEN/);
    expect(bindAuthProblem('127.0.0.1', null, false)).toBeNull();
    expect(bindAuthProblem('0.0.0.0', 'secret', false)).toBeNull();
    expect(bindAuthProblem('0.0.0.0', null, true)).toBeNull();
  });
});
