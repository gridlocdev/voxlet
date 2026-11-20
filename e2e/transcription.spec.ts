// Transcription on the NAS server (PRD §15): the server runs stand-in whisper-cli and ffmpeg scripts from
// test/fake-whisper, writes the transcript beside the memo, and the page shows it and finds the memo by its words.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { memoJson, toneWav } from './audio.ts';
import { expect, test, waitForApp, watchErrors } from './fixtures.ts';
import { NAS_PORT, ROOT } from './server.ts';

const URL = `http://127.0.0.1:${NAS_PORT}/`;
const FAKES = path.join(ROOT, 'test/fake-whisper');
const BASE = '2026-11-16 1840 Errands';
let dir: string;
let server: ChildProcess;

test.beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'voxlet-transcribe-e2e-'));
  writeFileSync(path.join(dir, `${BASE}.wav`), toneWav(3));
  writeFileSync(
    path.join(dir, `${BASE}.json`),
    memoJson({
      title: 'Errands',
      created: '2026-11-16T18:40:00Z',
      durationMs: 3000,
      audio: `${BASE}.wav`,
      id: 'm_tr1',
    }),
  );
  server = spawn(process.execPath, ['apps/server/out/main.js', '--dir', dir, '--port', String(NAS_PORT)], {
    cwd: ROOT,
    env: {
      ...process.env,
      PATH: `${FAKES}${path.delimiter}${process.env.PATH ?? ''}`,
      VOXLET_HOST: '127.0.0.1',
      VOXLET_WHISPER_MODEL: path.join(FAKES, 'ggml-fake.bin'),
      FAKE_WHISPER_SLEEP: '0.3',
    },
    stdio: 'ignore',
  });
  await expect
    .poll(
      () =>
        fetch(`${URL}api/info`).then(
          (r) => r.ok,
          () => false,
        ),
      { timeout: 10_000 },
    )
    .toBe(true);
});

test.afterEach(() => {
  server.kill();
  rmSync(dir, { recursive: true, force: true });
});

test.describe('Transcription', () => {
  test('transcribes a memo on the NAS, shows the text, and search finds and marks its words', async ({
    page,
  }) => {
    const errors = watchErrors(page);
    await page.goto(URL);
    await waitForApp(page);
    await page.getByRole('option', { name: /Errands/ }).click();
    await page.keyboard.press('ControlOrMeta+Shift+KeyT');
    await expect(
      page.getByRole('option', { name: /Transcribing…( \d+%)?|Waiting to transcribe/ }),
    ).toBeVisible();
    // While it works, the row's dots go . .. ... (no “0%” before whisper-cli reports how far it is).
    await expect
      .poll(() =>
        page.evaluate(() => {
          const dots = document.querySelector('.vx-memo-transcribing .vx-working-dots');
          return dots ? getComputedStyle(dots, '::after').animationName : 'none yet';
        }),
      )
      .toBe('vx-working-dots');
    const transcript = page.getByRole('region', { name: 'Transcript' });
    await expect(transcript).toContainText('Remember the blue umbrella.', { timeout: 15_000 });
    await expect(page.getByRole('option', { name: /Errands.*Transcript/ })).toBeVisible();
    expect(readFileSync(path.join(dir, `${BASE}.txt`), 'utf8')).toBe(
      'Remember the blue umbrella.\nCafé on Friday at noon.\n',
    );

    // Search reads the transcript, blind to case and accents, and marks the words in it.
    const search = page.getByRole('searchbox', { name: 'Search recordings' });
    await search.fill('UMBRELLA cafe');
    await expect(page.getByRole('option', { name: /Errands/ })).toBeVisible();
    await expect(transcript.locator('mark')).toHaveText(['umbrella', 'Café']);
    await search.fill('umbrellas');
    await expect(page.getByRole('option', { name: /Errands/ })).toHaveCount(0);
    await search.fill('');

    // Delete Transcript, then the notice's Undo puts it back.
    await page.keyboard.press('ControlOrMeta+KeyK');
    await expect(page.getByRole('combobox', { name: 'Type a command…' })).toBeFocused();
    await page.keyboard.type('Delete Transcript');
    await page.keyboard.press('Enter');
    await expect(transcript).toHaveCount(0);
    await expect.poll(() => existsSync(path.join(dir, `${BASE}.txt`))).toBe(false);
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(transcript).toContainText('Remember the blue umbrella.');
    expect(errors).toEqual([]);
  });
});
