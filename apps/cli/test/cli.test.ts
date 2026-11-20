// The CLI (PRD §20) on a throwaway memo folder: every command, its exit codes, and that it leaves the folder the way
// the app would.
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EbmlIds as Ids, TRASH_DIR, ebmlElement as element, uintBytes, writeWebm } from '@voxlet/core';
import { EXIT, audioDurationMs, run } from '../src/index.ts';

const FAKE = fileURLToPath(new URL('../../../test/fake-whisper', import.meta.url));
const NOW = new Date('2026-11-19T15:00:00Z');

/** A finished WebM of `frames` 20 ms frames. */
function webm(frames: number): Uint8Array {
  const text = (s: string) => new TextEncoder().encode(s);
  return writeWebm({
    header: element(Ids.EBML, element(0x4282, text('webm'))),
    timecodeScale: 1_000_000,
    muxingApp: 'Test',
    writingApp: 'Test',
    tracks: element(Ids.Tracks, element(0xae, element(0xd7, uintBytes(1)), element(0x86, text('A_OPUS')))),
    blocks: Array.from({ length: frames }, (_, i) => ({
      id: Ids.SimpleBlock,
      body: Uint8Array.from([0x81, 0, 0, 0x80, i % 256]),
      time: i * 20,
      track: 1,
    })),
  });
}

/** A WAV of `ms` of 8 kHz 8-bit silence. */
function wav(ms: number): Uint8Array {
  const data = (8000 * ms) / 1000;
  const bytes = new Uint8Array(44 + data);
  const view = new DataView(bytes.buffer);
  const ascii = (at: number, s: string) => [...s].forEach((ch, i) => view.setUint8(at + i, ch.charCodeAt(0)));
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + data, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 8000, true);
  view.setUint32(28, 8000, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  ascii(36, 'data');
  view.setUint32(40, data, true);
  return bytes;
}

let dir = '';
let inbox = '';
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'voxlet-cli-'));
  inbox = mkdtempSync(path.join(tmpdir(), 'voxlet-cli-in-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(inbox, { recursive: true, force: true });
});

async function voxlet(...argv: string[]) {
  let out = '';
  let err = '';
  const code = await run(argv, {
    out: (t) => (out += t),
    err: (t) => (err += t),
    env: { VOXLET_DIR: dir, PATH: FAKE, VOXLET_WHISPER_MODEL: path.join(FAKE, 'ggml-fake.bin') },
    cwd: inbox,
    now: () => NOW,
    timeZone: 'UTC',
  });
  return { code, out, err };
}

const files = (sub = '') => readdirSync(path.join(dir, sub)).sort();

async function imported(name: string, bytes: Uint8Array, ...more: string[]) {
  writeFileSync(path.join(inbox, name), bytes);
  const result = await voxlet('import', name, ...more);
  expect(result).toMatchObject({ code: EXIT.ok, err: '' });
  return result;
}

const listed = async () =>
  JSON.parse((await voxlet('list', '--json')).out) as { id: string; title: string }[];

describe('voxlet (PRD §20)', () => {
  it('imports audio with the title and time from its name, and lists it', async () => {
    await imported('2026-11-18 0905 Standup notes.webm', webm(150));
    await imported('Kitchen idea.wav', wav(2000), '--folder', 'Ideas');
    expect(files()).toEqual([
      '2026-11-18 0905 Standup notes.json',
      '2026-11-18 0905 Standup notes.webm',
      'Ideas',
    ]);
    const memos = await listed();
    expect(memos.map((m) => [m.title, (m as { folder?: string }).folder])).toEqual([
      ['Kitchen idea', 'Ideas'],
      ['Standup notes', ''],
    ]);
    const text = (await voxlet('list')).out;
    expect(text).toContain('2026-11-18 09:05     0:03     Standup notes');
    expect((await voxlet('list', '--folder', 'Ideas')).out).not.toContain('Standup');
  });

  it('renames, moves, deletes and recovers, by title or id', async () => {
    await imported('2026-11-18 0905 Standup notes.webm', webm(150));
    expect((await voxlet('rename', 'standup NOTES', 'Monday standup')).code).toBe(EXIT.ok);
    expect(files()).toContain('2026-11-18 0905 Monday standup.webm');
    const [memo] = await listed();
    expect((await voxlet('move', memo!.id, 'Work')).out).toBe('Moved “Monday standup” to “Work”.\n');
    expect(files('Work')).toEqual([
      '2026-11-18 0905 Monday standup.json',
      '2026-11-18 0905 Monday standup.webm',
    ]);
    expect((await voxlet('delete', memo!.id)).code).toBe(EXIT.ok);
    expect(await listed()).toEqual([]);
    expect(files(TRASH_DIR).length).toBeGreaterThan(0);
    expect((await voxlet('recover', memo!.id)).out).toBe('Recovered “Monday standup”.\n');
    expect((await listed()).map((m) => m.id)).toEqual([memo!.id]);
  });

  it('trims a WebM memo, keeping the old audio in the trash', async () => {
    await imported('2026-11-18 0905 Standup notes.webm', webm(500));
    const result = await voxlet('trim', 'Standup notes', '--start', '1', '--end', '3.5');
    expect(result).toMatchObject({ code: EXIT.ok });
    expect(result.out).toContain('to 0:02');
    const shown = JSON.parse((await voxlet('show', 'Standup notes', '--json')).out) as { durationMs: number };
    expect(shown.durationMs).toBe(2500);
    expect(readdirSync(path.join(dir, TRASH_DIR)).some((n) => n.includes('before trim'))).toBe(true);
    expect((await voxlet('trim', 'Standup notes', '--start', '2', '--end', '1')).code).toBe(EXIT.usage);
  });

  it('transcribes with whisper.cpp, then search finds words in the transcript', async () => {
    await imported('2026-11-18 0905 Standup notes.webm', webm(150));
    await imported('2026-11-18 1000 Groceries.webm', webm(150));
    const result = await voxlet('transcribe', '--all-untranscribed');
    expect(result).toMatchObject({ code: EXIT.ok });
    expect(result.out.match(/Transcribed/g)).toHaveLength(2);
    expect(files()).toContain('2026-11-18 0905 Standup notes.txt');
    expect((await voxlet('transcribe', '--all-untranscribed')).out).toBe('Every memo has a transcript.\n');
    const transcript = readFileSync(path.join(dir, '2026-11-18 0905 Standup notes.txt'), 'utf8');
    const word = transcript.split(/\W+/).find((w) => w.length > 3)!;
    const found = JSON.parse((await voxlet('search', word.toUpperCase(), '--json')).out) as unknown[];
    expect(found).toHaveLength(2);
    expect((await voxlet('search', 'groceries')).out).toContain('Groceries');
    expect((await voxlet('show', 'Groceries')).out).toContain('transcript: whisper.cpp');
  });

  it('says what is missing for transcription', async () => {
    await imported('2026-11-18 0905 Standup notes.webm', webm(150));
    let err = '';
    const code = await run(['transcribe', 'Standup notes'], {
      out: () => undefined,
      err: (t) => (err += t),
      env: { VOXLET_DIR: dir, PATH: '/nowhere', HOME: '/nowhere' },
      cwd: inbox,
      now: () => NOW,
    });
    expect(code).toBe(EXIT.error);
    // whisper-cli and ffmpeg may be on this machine in Homebrew's folders; HOME has no model.
    expect(err).toMatch(/Transcription needs (whisper-cli, )?(ffmpeg, )?model\./);
  });

  it('exits 2 for bad usage and 1 for a memo it can’t find', async () => {
    expect((await voxlet()).code).toBe(EXIT.usage);
    expect((await voxlet('frobnicate')).code).toBe(EXIT.usage);
    expect((await voxlet('list', '--bogus')).code).toBe(EXIT.usage);
    expect((await voxlet('--help')).out).toContain('Usage: voxlet');
    expect((await voxlet('--version')).out).toMatch(/^\d+\.\d+\.\d+\n$/);
    const missing = await voxlet('show', 'Nothing');
    expect(missing).toMatchObject({
      code: EXIT.error,
      err: 'voxlet: No memo has the id or title “Nothing”.\n',
    });
    expect((await voxlet('list', '--dir', path.join(dir, 'nope'))).code).toBe(EXIT.error);
  });

  it('asks for an id when two memos share a title', async () => {
    await imported('2026-11-18 0905 Idea.webm', webm(50));
    await imported('2026-11-18 1005 Idea.webm', webm(50));
    const result = await voxlet('delete', 'Idea');
    expect(result.code).toBe(EXIT.error);
    expect(result.err).toContain('2 memos are called “Idea”');
  });

  it('exits 3 when the memo changed somewhere else meanwhile', async () => {
    await imported('2026-11-18 0905 Standup notes.webm', webm(50));
    const meta = path.join(dir, '2026-11-18 0905 Standup notes.json');
    const original = readFileSync(meta, 'utf8');
    // Another app's edit lands between the CLI's read and its write: the CLI's version check refuses.
    let err = '';
    const code = await run(['rename', 'Standup notes', 'Mine'], {
      out: () => undefined,
      err: (t) => (err += t),
      env: { VOXLET_DIR: dir },
      cwd: inbox,
      now: () => {
        writeFileSync(meta, original.replace('"Standup notes"', '"Theirs"'));
        return NOW;
      },
      timeZone: 'UTC',
    });
    expect(code).toBe(EXIT.conflict);
    expect(err).toContain('changed somewhere else');
  });
});

describe('audio length from the file', () => {
  it('reads WebM and WAV, and says 0 for what it can’t read', () => {
    expect(audioDurationMs(webm(150), 'webm')).toBe(3000);
    expect(audioDurationMs(wav(1500), 'wav')).toBe(1500);
    expect(audioDurationMs(new Uint8Array(10), 'mp3')).toBe(0);
    expect(audioDurationMs(new Uint8Array(10), 'wav')).toBe(0);
  });
});
