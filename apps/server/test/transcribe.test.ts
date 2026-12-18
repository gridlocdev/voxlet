// Transcription on the NAS server (PRD §15): the fake whisper.cpp tools stand in for the real ones.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { Library, NasStore, NasTranscriber, TranscribeCancelled, type NasInfo } from '@voxlet/ui';
import { createServer } from '../src/index.ts';

const FAKE = fileURLToPath(new URL('../../../test/fake-whisper', import.meta.url));
// The stand-ins are shell scripts, and batch files on Windows.
const EXT = process.platform === 'win32' ? '.cmd' : '';
const whisper = {
  whisperCli: path.join(FAKE, `whisper-cli${EXT}`),
  ffmpeg: path.join(FAKE, `ffmpeg${EXT}`),
  model: path.join(FAKE, 'ggml-fake.bin'),
};
const temp = mkdtempSync(path.join(tmpdir(), 'voxlet-transcribe-'));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
let n = 0;
let close: () => Promise<void> = () => Promise.resolve();
afterEach(async () => {
  delete process.env.FAKE_WHISPER_SLEEP;
  delete process.env.FAKE_WHISPER_FAIL;
  await close();
});

async function serve(withWhisper: boolean) {
  const dir = path.join(temp, String(++n));
  mkdirSync(dir);
  const server = createServer({
    dir,
    staticDir: null,
    token: null,
    allowedHosts: [],
    version: '1.0.0',
    now: () => new Date('2026-11-19T15:00:00Z'),
    whisper: withWhisper ? whisper : null,
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  close = () => new Promise((r) => server.close(() => r()));
  const store = new NasStore('Memos', null, base);
  const library = new Library(store);
  const key = await library.save(
    {
      bytes: Uint8Array.from([1, 2, 3]),
      mime: 'audio/wav',
      startedAt: new Date('2026-11-19T14:32:01Z'),
      durationMs: 3000,
      peaks: '',
    },
    { timeZone: 'UTC', random: 1 },
  );
  const info = (await (await fetch(`${base}api/info`)).json()) as NasInfo;
  return {
    store,
    library,
    memo: () => library.find(key)!,
    key,
    transcriber: new NasTranscriber(store, info.transcribe),
  };
}

describe('transcription on the NAS server (§15)', () => {
  it('says what is missing when the server has no whisper', async () => {
    const { transcriber } = await serve(false);
    expect(await transcriber.check()).toContain('Transcription needs whisper-cli');
  });

  it('runs the job, reports progress, and writes the transcript beside the memo', async () => {
    const { library, memo, key, transcriber } = await serve(true);
    expect(await transcriber.check()).toBeNull();
    const job = transcriber.start(memo(), () => undefined);
    expect(await job.done).toBeNull();
    await library.refresh();
    expect(library.transcripts.value.get(key)).toBe('Remember the blue umbrella.\nCafé on Friday at noon.\n');
    expect(memo().meta!.transcript).toEqual({
      engine: 'whisper.cpp',
      model: 'ggml-fake',
      language: 'en',
      at: '2026-11-19T15:00:00.000Z',
    });
  });

  it('cancels a running job, and says why one failed', { timeout: 15_000 }, async () => {
    const { memo, transcriber } = await serve(true);
    process.env.FAKE_WHISPER_SLEEP = '1';
    const seen: number[] = [];
    let job = transcriber.start(memo(), (p) => {
      seen.push(p);
      job.cancel();
    });
    await expect(job.done).rejects.toBeInstanceOf(TranscribeCancelled);
    delete process.env.FAKE_WHISPER_SLEEP;
    process.env.FAKE_WHISPER_FAIL = '1';
    job = transcriber.start(memo(), () => undefined);
    await expect(job.done).rejects.toThrow('whisper-cli failed');
  });
});
