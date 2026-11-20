import { describe, expect, it, vi } from 'vitest';
import { TranscribeCancelled, type Transcriber, type TranscriptCopy } from '@voxlet/ui';
import { NO_TRANSCRIBER, desktopTranscriber, type VoxletNative } from '../src/index.ts';
import { makeApp, record, type TestApp } from './helpers.ts';

const COPY: TranscriptCopy = {
  text: 'Remember the blue umbrella.\nCafé on Friday at noon.\n',
  info: { engine: 'whisper.cpp', model: 'fake', language: 'en', at: '2026-11-17T10:00:00.000Z' },
};

/** A transcriber the test finishes by hand. */
function handTranscriber(problem: string | null = null) {
  const jobs: {
    key: string;
    progress: (p: number) => void;
    finish: (c: TranscriptCopy) => void;
    fail: (e: Error) => void;
  }[] = [];
  const transcriber: Transcriber = {
    check: () => Promise.resolve(problem),
    start(memo, onProgress) {
      let finish!: (c: TranscriptCopy) => void;
      let fail!: (e: Error) => void;
      const done = new Promise<TranscriptCopy>((res, rej) => {
        finish = res;
        fail = rej;
      });
      jobs.push({ key: memo.key, progress: onProgress, finish, fail });
      return { done, cancel: () => fail(new TranscribeCancelled()) };
    },
  };
  return { transcriber, jobs };
}

/** Records a memo and returns its key (the clock stands still, so the newest isn't always first). */
async function oneMemo(t: TestApp): Promise<string> {
  const before = new Set(t.app.memos.value.map((m) => m.key));
  await record(t, 2000);
  await t.app.whenSaved();
  return t.app.memos.value.find((m) => !before.has(m.key))!.key;
}

describe('transcription (PRD §15)', () => {
  it('says why where nothing can transcribe', async () => {
    const t = await makeApp();
    await oneMemo(t);
    t.catalog.run('edit.transcribe');
    await vi.waitFor(() => expect(t.app.notice.value?.text).toBe(NO_TRANSCRIBER));
    const missing = await makeApp(
      {},
      { transcriber: handTranscriber('Transcription needs whisper-cli.').transcriber },
    );
    await missing.app.transcribing.transcribe(await oneMemo(missing));
    expect(missing.app.notice.value?.text).toBe('Transcription needs whisper-cli.');
  });

  it('queues, shows progress, writes the transcript, searches it, and Delete Transcript undoes', async () => {
    const hand = handTranscriber();
    const t = await makeApp({}, { transcriber: hand.transcriber });
    const first = await oneMemo(t);
    const second = await oneMemo(t);
    await t.app.transcribing.transcribe(first);
    await t.app.transcribing.transcribe(second);
    await vi.waitFor(() => expect(hand.jobs).toHaveLength(1));
    expect(t.app.transcribing.status(second)).toBe('Waiting to transcribe');
    // No “0%” before whisper-cli's first report: a short memo never gets one.
    expect(t.app.transcribing.status(first)).toBe('Transcribing…');
    expect(t.app.transcribing.percent(first)).toBe(0);
    hand.jobs[0]!.progress(40);
    expect(t.app.transcribing.status(first)).toBe('Transcribing… 40%');
    hand.jobs[0]!.finish(COPY);
    await vi.waitFor(() => expect(t.app.transcripts.value.get(first)).toBe(COPY.text));
    expect(t.app.library.value!.find(first)!.meta!.transcript).toMatchObject({ engine: 'whisper.cpp' });
    // The second runs next; cancelling it says so and writes nothing.
    await vi.waitFor(() => expect(hand.jobs).toHaveLength(2));
    t.app.transcribing.cancel(second);
    await t.app.transcribing.idle();
    expect(t.app.notice.value?.text).toMatch(/^Stopped transcribing/);
    expect(t.app.transcripts.value.has(second)).toBe(false);

    t.app.sidebar.query.value = 'umbrela';
    expect(t.app.sidebar.visible.value).toEqual([]);
    t.app.sidebar.query.value = 'CAFE umbrella';
    expect(t.app.sidebar.visible.value.map((m) => m.key)).toEqual([first]);
    t.app.sidebar.query.value = '';

    await t.app.select(first);
    t.catalog.run('edit.deleteTranscript');
    await t.app.whenSaved();
    expect(t.app.transcripts.value.has(first)).toBe(false);
    expect(t.store.paths().some((p) => p.endsWith('.txt'))).toBe(false);
    t.catalog.run('edit.undo');
    await t.app.whenSaved();
    expect(t.app.transcripts.value.get(first)).toBe(COPY.text);
  });

  it('transcribes a new recording when Settings says so', async () => {
    const hand = handTranscriber();
    const t = await makeApp({ autoTranscribe: true }, { transcriber: hand.transcriber });
    const key = await oneMemo(t);
    await vi.waitFor(() => expect(hand.jobs.map((j) => j.key)).toEqual([key]));
    // A transcription under way doesn't hold up closing the window.
    expect(await t.app.whenSaved()).toBe(true);
  });

  it('desktop: runs in the main process, routes progress by job, and keeps only the error’s own words', async () => {
    let progress: (job: string, percent: number) => void = () => undefined;
    const runs: { job: string; audio: string }[] = [];
    const native = {
      transcribe: {
        check: () => Promise.resolve(null),
        run: (req: { job: string; audio: string }) => {
          runs.push(req);
          progress(req.job, 80);
          return runs.length === 1
            ? Promise.resolve({ text: 'Hi.\n', language: 'en', model: 'fake' })
            : Promise.reject(
                new Error("Error invoking remote method 'voxlet:transcribe': Error: whisper-cli failed"),
              );
        },
        cancel: () => undefined,
        onProgress: (fn: typeof progress) => (progress = fn),
      },
    } as unknown as VoxletNative;
    const transcriber = desktopTranscriber(
      native,
      () => ({ whisperCli: '', ffmpeg: '', model: '' }),
      () => 0,
    );
    const memo = { key: 'k', title: 'Memo', audioPath: 'a.m4a' } as Parameters<Transcriber['start']>[0];
    const seen: number[] = [];
    const copy = await transcriber.start(memo, (p) => seen.push(p)).done;
    expect(copy).toEqual({
      text: 'Hi.\n',
      info: { engine: 'whisper.cpp', model: 'fake', language: 'en', at: '1970-01-01T00:00:00.000Z' },
    });
    expect(seen).toEqual([80]);
    expect(runs[0]!.audio).toBe('a.m4a');
    await expect(transcriber.start(memo, () => undefined).done).rejects.toThrow(/^whisper-cli failed$/);
  });
});
