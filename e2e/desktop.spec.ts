// Desktop smoke test: the built Electron app starts headless (no window, Dock icon or system dialog) on a throwaway
// profile, asks for a memo folder once and lists the memos in it. `just e2e-desktop` builds it first. Headless,
// the app never asks macOS for the microphone, so this can't record from a real one, and system audio is a test
// tone, so it never records what the computer plays.
import { execFileSync, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron, type ElectronApplication } from '@playwright/test';
import { memoJson, toneWav } from './audio.ts';
import { expect, test, waitForApp, watchErrors } from './fixtures.ts';
import { NAS_PORT, ROOT } from './server.ts';

const DESKTOP = fileURLToPath(new URL('../apps/desktop', import.meta.url));

/** The processes whose command line mentions `marker` (every Electron helper carries the profile path). */
function processesWith(marker: string): string[] {
  try {
    return execFileSync('pgrep', ['-f', marker], { encoding: 'utf8' }).split('\n').filter(Boolean);
  } catch {
    return []; // pgrep exits 1 when nothing matches
  }
}

/**
 * Closes the app, kills it if it hangs, and checks that none of its processes are left. Pass `main` when the app may
 * have exited already: Playwright's handle to it is gone by then.
 */
async function closeApp(app: ElectronApplication, profile: string, main = app.process()): Promise<void> {
  if (main.exitCode === null && main.signalCode === null)
    await Promise.race([app.close().catch(() => undefined), new Promise((r) => setTimeout(r, 10_000))]);
  if (main.exitCode === null && main.signalCode === null) main.kill('SIGKILL');
  for (const pid of processesWith(profile)) process.kill(Number(pid), 'SIGKILL');
  await expect.poll(() => processesWith(profile), { message: 'no Electron process is left' }).toEqual([]);
}

/** The menu bar item with this label, wherever it is, and clicks it when `click` is set; null when there is none. */
const menuItem = (app: ElectronApplication, label: string, click = false) =>
  app.evaluate(
    ({ Menu }, [label, click]) => {
      const find = (items: readonly Electron.MenuItem[]): Electron.MenuItem | null => {
        for (const i of items) {
          if (i.label === label) return i;
          const inner = i.submenu && find(i.submenu.items);
          if (inner) return inner;
        }
        return null;
      };
      const item = find(Menu.getApplicationMenu()?.items ?? []);
      if (item && click) item.click();
      return item && { enabled: item.enabled };
    },
    [label, click] as const,
  );

/** What the headless app recorded instead of showing. */
const suppressed = (app: ElectronApplication) =>
  app.evaluate(
    () => (globalThis as { voxletHeadless?: { suppressed: unknown[] } }).voxletHeadless?.suppressed,
  );

test.describe('Desktop app', () => {
  test('starts headless, asks for a folder once and lists the memos in it', async () => {
    // realpath: macOS's temp folder is behind a symlink, and the app may report or compare the real path.
    const temp = realpathSync(mkdtempSync(path.join(tmpdir(), 'voxlet-e2e-')));
    const profile = path.join(temp, 'profile');
    const documents = path.join(temp, 'Documents');
    const launch = () =>
      electron.launch({
        cwd: DESKTOP,
        args: ['out/main.js'],
        env: { ...process.env, VOXLET_HEADLESS: '1', VOXLET_USER_DATA: profile, VOXLET_DOCUMENTS: documents },
      });
    try {
      const app = await launch();
      try {
        expect(await app.evaluate(({ app }) => app.getPath('userData')), 'the throwaway profile').toBe(
          profile,
        );
        const window = await app.firstWindow();
        const errors = watchErrors(window);
        const ask = window.getByRole('dialog', { name: 'Where should Voxlet keep memos?' });
        await expect(ask).toBeVisible();
        await ask.getByRole('button', { name: 'Use Documents/Voxlet' }).click();
        await expect(ask).toBeHidden();
        await waitForApp(window);
        await expect(window.getByText('No recordings. Press ⌘N to record.')).toBeVisible();
        expect(
          await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.isVisible())),
          'no window shows on the screen',
        ).toBe(false);
        // Headless, the microphone is refused without asking macOS, and the app says so.
        await window.keyboard.press('ControlOrMeta+KeyN');
        await expect(window.getByRole('contentinfo')).toContainText('Voxlet can’t use the microphone.');
        await expect(window.getByRole('button', { name: 'Open Privacy Settings' })).toBeVisible();
        expect(errors).toEqual([]);
      } finally {
        await closeApp(app, profile);
      }

      // A memo made elsewhere (another Mac, the NAS) appears; the folder is remembered.
      const folder = path.join(documents, 'Voxlet');
      mkdirSync(folder, { recursive: true });
      const audio = '2026-11-16 0900 Standup notes.wav';
      writeFileSync(path.join(folder, audio), toneWav(2));
      writeFileSync(
        path.join(folder, '2026-11-16 0900 Standup notes.json'),
        memoJson({
          title: 'Standup notes',
          created: '2026-11-16T09:00:00Z',
          durationMs: 2000,
          audio,
          id: 'm_20261116T090000Z_000001',
        }),
      );
      const again = await launch();
      try {
        const window = await again.firstWindow();
        const errors = watchErrors(window);
        await waitForApp(window);
        await expect(window.getByRole('dialog')).toHaveCount(0);
        await expect(
          window.getByRole('contentinfo').getByText(/^Folder: /),
          'the folder is remembered',
        ).toHaveText('Folder: Voxlet');
        await window.getByText('Standup notes').click();
        await expect(window.getByRole('region', { name: 'Player' }).getByRole('heading')).toHaveText(
          'Standup notes',
        );
        await window.keyboard.press('Space');
        await expect(window.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
        expect(errors).toEqual([]);
      } finally {
        await closeApp(again, profile);
      }

      // The app stopped while recording (PRD §5.4): the next start offers what was written.
      const spool = path.join(folder, '.voxlet', 'recording');
      mkdirSync(spool, { recursive: true });
      const json = path.join(spool, 'abc.json');
      const part = path.join(spool, 'abc.0000.part');
      writeFileSync(json, JSON.stringify({ startedAt: '2026-11-16T10:15:00.000Z', mime: 'audio/wav' }));
      writeFileSync(part, toneWav(2));
      const hourAgo = new Date(Date.now() - 3_600_000);
      for (const file of [json, part]) utimesSync(file, hourAgo, hourAgo);
      const third = await launch();
      try {
        const window = await third.firstWindow();
        const errors = watchErrors(window);
        const ask = window.getByRole('dialog', { name: 'A recording didn’t finish' });
        await expect(ask).toBeVisible();
        await ask.getByRole('button', { name: 'Save It' }).click();
        await expect(ask).toBeHidden();
        await expect(window.getByRole('option', { name: /New Recording|Standup notes/ })).toHaveCount(2);
        await expect(window.getByRole('contentinfo')).toContainText('Saved “New Recording”.');
        expect(readdirSync(spool)).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await closeApp(third, profile);
      }
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });

  test('syncs the memo folder with a NAS server both ways (PRD §12)', async () => {
    const temp = realpathSync(mkdtempSync(path.join(tmpdir(), 'voxlet-e2e-')));
    const profile = path.join(temp, 'profile');
    const folder = path.join(temp, 'Documents', 'Voxlet');
    const nas = path.join(temp, 'nas');
    mkdirSync(folder, { recursive: true });
    mkdirSync(nas);
    const put = (dir: string, base: string, title: string, id: string) => {
      writeFileSync(path.join(dir, `${base}.wav`), toneWav(2));
      writeFileSync(
        path.join(dir, `${base}.json`),
        memoJson({ title, created: '2026-11-16T09:00:00Z', durationMs: 2000, audio: `${base}.wav`, id }),
      );
    };
    put(folder, '2026-11-16 0900 Here first', 'Here first', 'm_20261116T090000Z_00000a');
    put(nas, '2026-11-16 0905 On the NAS', 'On the NAS', 'm_20261116T090500Z_00000b');
    const port = NAS_PORT + 1;
    const server = spawn(
      process.execPath,
      ['apps/server/out/main.js', '--dir', nas, '--port', String(port)],
      {
        cwd: ROOT,
        env: { ...process.env, VOXLET_HOST: '127.0.0.1', VOXLET_TOKEN: 'e2e-token' },
        stdio: 'ignore',
      },
    );
    try {
      const app = await electron.launch({
        cwd: DESKTOP,
        args: ['out/main.js'],
        env: {
          ...process.env,
          VOXLET_HEADLESS: '1',
          VOXLET_USER_DATA: profile,
          VOXLET_DOCUMENTS: path.join(temp, 'Documents'),
        },
      });
      try {
        const window = await app.firstWindow();
        const errors = watchErrors(window);
        await window.getByRole('button', { name: 'Use Documents/Voxlet' }).click();
        await waitForApp(window);
        await window.keyboard.press('ControlOrMeta+Comma');
        const settings = window.getByRole('dialog', { name: 'Settings' });
        await settings.getByLabel('NAS token').fill('e2e-token');
        await settings.getByLabel('Sync with NAS').fill(`http://127.0.0.1:${port}`);
        await settings.getByLabel('NAS token').focus();
        await window.keyboard.press('Escape');
        await expect(window.getByRole('contentinfo').getByText(/^Synced/)).toHaveText(/^Synced \d\d:\d\d$/, {
          timeout: 15_000,
        });
        await expect(window.getByRole('option', { name: /On the NAS/ })).toBeVisible();
        expect(
          readdirSync(nas)
            .filter((f) => f.startsWith('2026'))
            .sort(),
        ).toEqual([
          '2026-11-16 0900 Here first.json',
          '2026-11-16 0900 Here first.wav',
          '2026-11-16 0905 On the NAS.json',
          '2026-11-16 0905 On the NAS.wav',
        ]);
        expect(existsSync(path.join(folder, '.voxlet', 'sync.json')), 'the base is kept').toBe(true);

        // ⇧⌘Y syncs now, without waiting for the next round.
        put(nas, '2026-11-16 0910 Later on the NAS', 'Later on the NAS', 'm_20261116T091000Z_00000c');
        await window.keyboard.press('ControlOrMeta+Shift+KeyY');
        await expect(window.getByRole('option', { name: /Later on the NAS/ })).toBeVisible();
        expect(errors).toEqual([]);
      } finally {
        await closeApp(app, profile);
      }
    } finally {
      server.kill();
      rmSync(temp, { recursive: true, force: true });
    }
  });

  test('transcribes a memo in the main process with the tools named in Settings (PRD §15)', async () => {
    const temp = realpathSync(mkdtempSync(path.join(tmpdir(), 'voxlet-e2e-')));
    const profile = path.join(temp, 'profile');
    const folder = path.join(temp, 'Documents', 'Voxlet');
    const fakes = path.join(ROOT, 'test/fake-whisper');
    mkdirSync(folder, { recursive: true });
    const base = '2026-11-16 0900 Errands';
    writeFileSync(path.join(folder, `${base}.wav`), toneWav(2));
    writeFileSync(
      path.join(folder, `${base}.json`),
      memoJson({
        title: 'Errands',
        created: '2026-11-16T09:00:00Z',
        durationMs: 2000,
        audio: `${base}.wav`,
        id: 'm_tr2',
      }),
    );
    try {
      const app = await electron.launch({
        cwd: DESKTOP,
        args: ['out/main.js'],
        env: {
          ...process.env,
          VOXLET_HEADLESS: '1',
          VOXLET_USER_DATA: profile,
          VOXLET_DOCUMENTS: path.join(temp, 'Documents'),
        },
      });
      try {
        const window = await app.firstWindow();
        const errors = watchErrors(window);
        await window.getByRole('button', { name: 'Use Documents/Voxlet' }).click();
        await waitForApp(window);
        await window.keyboard.press('ControlOrMeta+Comma');
        const settings = window.getByRole('dialog', { name: 'Settings' });
        await settings.getByLabel('whisper-cli').fill(path.join(fakes, 'whisper-cli'));
        await settings.getByLabel('ffmpeg').fill(path.join(fakes, 'ffmpeg'));
        await settings.getByLabel('Whisper model').fill(path.join(fakes, 'ggml-fake.bin'));
        // ⌘↩ presses Done from the field it was typed in, and the field keeps what was typed.
        await window.keyboard.press('ControlOrMeta+Enter');
        await expect(settings).toBeHidden();
        await window.getByRole('option', { name: /Errands/ }).click();
        await window.keyboard.press('ControlOrMeta+Shift+KeyT');
        await expect(window.getByRole('region', { name: 'Transcript' })).toContainText(
          'Café on Friday at noon.',
          { timeout: 15_000 },
        );
        expect(
          readdirSync(folder)
            .filter((f) => f.startsWith('2026'))
            .sort(),
        ).toEqual([`${base}.json`, `${base}.txt`, `${base}.wav`]);
        expect(errors).toEqual([]);
      } finally {
        await closeApp(app, profile);
      }
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });

  test('records the system audio, a test tone when headless, and a refusal offers Privacy Settings (PRD §5.5)', async () => {
    const temp = realpathSync(mkdtempSync(path.join(tmpdir(), 'voxlet-e2e-')));
    const profile = path.join(temp, 'profile');
    const folder = path.join(temp, 'Documents', 'Voxlet');
    try {
      const app = await electron.launch({
        cwd: DESKTOP,
        args: ['out/main.js'],
        env: {
          ...process.env,
          VOXLET_HEADLESS: '1',
          VOXLET_USER_DATA: profile,
          VOXLET_DOCUMENTS: path.join(temp, 'Documents'),
        },
      });
      try {
        const window = await app.firstWindow();
        const errors = watchErrors(window);
        await window.getByRole('button', { name: 'Use Documents/Voxlet' }).click();
        await waitForApp(window);
        // Record from, beside the record button, is the same choice as in Settings.
        const recordFrom = window.getByRole('banner').getByRole('combobox', { name: 'Record from' });
        await recordFrom.selectOption('system');
        await window.keyboard.press('ControlOrMeta+Comma');
        const settings = window.getByRole('dialog', { name: 'Settings' });
        await expect(settings.getByLabel('Record from')).toHaveValue('system');
        // Escape closes the dialog once focus has moved into it.
        await expect(settings.locator(':focus')).toHaveCount(1);
        await window.keyboard.press('Escape');
        await expect(settings).toBeHidden();
        // ⌘N still records with the dropdown focused, though its own keys stay with it.
        await recordFrom.focus();
        if (process.env.VOXLET_SHOT) await window.screenshot({ path: process.env.VOXLET_SHOT });

        // No microphone is asked for: only the system audio, which headless is a test tone.
        await window.keyboard.press('ControlOrMeta+KeyN');
        await expect(window.getByRole('contentinfo')).toContainText(/Recording/);
        await expect(recordFrom, 'off while recording').toBeDisabled();
        await expect(window.getByRole('timer', { name: 'Recording time' })).toHaveText('0:02', {
          timeout: 5000,
        });
        await window.keyboard.press('ControlOrMeta+KeyN');
        await expect(window.getByRole('option', { name: /New Recording/ })).toBeVisible();
        const meta = readdirSync(folder).find((f) => f.endsWith('.json'))!;
        const saved = JSON.parse(readFileSync(path.join(folder, meta), 'utf8')) as {
          source?: string;
          durationMs: number;
        };
        expect(saved.source).toBe('system');
        expect(saved.durationMs).toBeGreaterThan(1000);
        await expect(window.getByRole('contentinfo')).toContainText('Saved');
        await expect(recordFrom, 'on again once saved').toBeEnabled();

        // Refused, as the system would: the window says so and Open Privacy Settings opens nothing.
        await app.evaluate(() => {
          (
            globalThis as { voxletHeadless?: { refuseSystemAudio: boolean } }
          ).voxletHeadless!.refuseSystemAudio = true;
        });
        await window.keyboard.press('ControlOrMeta+KeyN');
        await expect(
          window.getByRole('status').filter({ hasText: 'Voxlet can’t record system audio.' }),
        ).toHaveCount(1);
        await window.getByRole('button', { name: 'Open Privacy Settings' }).click();
        await expect
          .poll(() => suppressed(app))
          .toEqual([
            { kind: 'system-audio-prompt', detail: 'test tone' },
            { kind: 'system-audio-prompt', detail: 'refused' },
            { kind: 'open-external', detail: expect.stringContaining('Privacy_ScreenCapture') as unknown },
          ]);
        expect(errors).toEqual([]);
      } finally {
        await closeApp(app, profile);
      }
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });

  test('the menu bar runs the page’s commands, and closing the window mid-recording saves it first', async () => {
    const temp = realpathSync(mkdtempSync(path.join(tmpdir(), 'voxlet-e2e-')));
    const profile = path.join(temp, 'profile');
    const folder = path.join(temp, 'Documents', 'Voxlet');
    try {
      const app = await electron.launch({
        cwd: DESKTOP,
        args: ['out/main.js'],
        env: {
          ...process.env,
          VOXLET_HEADLESS: '1',
          VOXLET_USER_DATA: profile,
          VOXLET_DOCUMENTS: path.join(temp, 'Documents'),
        },
      });
      const main = app.process();
      const exited = new Promise<void>((r) => main.once('exit', () => r()));
      try {
        const window = await app.firstWindow();
        const errors = watchErrors(window);
        await window.getByRole('button', { name: 'Use Documents/Voxlet' }).click();
        await waitForApp(window);

        // The page hands its menus to the main process; a click there runs the command in the page.
        await expect.poll(() => menuItem(app, 'Open Memo Folder…')).toMatchObject({ enabled: true });
        expect(await menuItem(app, 'Settings…', true)).toMatchObject({ enabled: true });
        const settings = window.getByRole('dialog', { name: 'Settings' });
        await expect(settings).toBeVisible();
        await settings.getByLabel('Record from').selectOption('system');
        await window.keyboard.press('Escape');
        await expect(settings).toBeHidden();

        // Closing asks the page first, which saves the recording before the window goes.
        await window.keyboard.press('ControlOrMeta+KeyN');
        await expect(window.getByRole('timer', { name: 'Recording time' })).toHaveText('0:01', {
          timeout: 5000,
        });
        expect(errors).toEqual([]);
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
        await Promise.race([exited, new Promise((r) => setTimeout(r, 15_000))]);
        expect(main.exitCode, 'the app quit once the window had closed').not.toBeNull();
        const meta = readdirSync(folder).filter((f) => f.endsWith('.json'));
        expect(meta).toHaveLength(1);
        const saved = JSON.parse(readFileSync(path.join(folder, meta[0]!), 'utf8')) as { durationMs: number };
        expect(saved.durationMs).toBeGreaterThan(500);
      } finally {
        await closeApp(app, profile, main);
      }
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });

  for (const crash of ['uncaught exception', 'unhandled rejection'] as const)
    test(`an ${crash} in the main process exits with an error instead of showing Electron's dialog`, async () => {
      const app = await electron.launch({ cwd: DESKTOP, args: ['out/main.js', '--headless'] });
      const profile = await app.evaluate(({ app }) => app.getPath('userData'));
      const main = app.process();
      let stderr = '';
      main.stderr?.on('data', (d: Buffer) => (stderr += d.toString()));
      const exited = new Promise<number | null>((r) => main.once('exit', (code) => r(code)));
      try {
        await app.firstWindow();
        await app.evaluate((_e, kind) => {
          setTimeout(() => {
            if (kind === 'uncaught exception') throw new Error('test crash');
            void Promise.reject(new Error('test crash'));
          }, 0);
        }, crash);
        // With the dialog up, the process would wait for a click and never exit.
        expect(
          await Promise.race([exited, new Promise((r) => setTimeout(() => r('still running'), 10_000))]),
        ).toBe(1);
        expect(stderr).toContain(`Voxlet main process: ${crash}: Error: test crash`);
      } finally {
        await closeApp(app, profile, main);
      }
    });

  test('--headless alone: a throwaway profile, muted, and no system dialog, menu or other app', async () => {
    const app = await electron.launch({ cwd: DESKTOP, args: ['out/main.js', '--headless'] });
    const profile = await app.evaluate(({ app }) => app.getPath('userData'));
    try {
      expect(path.basename(profile), 'a throwaway profile').toMatch(/^voxlet-headless-/);
      expect(await app.evaluate(({ app }) => app.getPath('documents'))).toBe(path.join(profile, 'Documents'));
      const window = await app.firstWindow();
      const errors = watchErrors(window);
      expect(
        await app.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows().every((w) => w.webContents.isAudioMuted()),
        ),
        'muted',
      ).toBe(true);

      // Open Memo Folder answers from the test, without the system's folder dialog.
      const folder = path.join(profile, 'Picked');
      mkdirSync(folder);
      await app.evaluate((_e, f) => {
        (globalThis as { voxletHeadless?: { chooseFolder: string | null } }).voxletHeadless!.chooseFolder = f;
      }, folder);
      await window.getByRole('button', { name: 'Choose Folder…' }).click();
      await waitForApp(window);
      await expect(window.getByRole('contentinfo').getByText(/^Folder: /)).toHaveText('Folder: Picked');
      // ⌘O opens another one the same way.
      const other = path.join(profile, 'Other');
      mkdirSync(other);
      await app.evaluate((_e, f) => {
        (globalThis as { voxletHeadless?: { chooseFolder: string | null } }).voxletHeadless!.chooseFolder = f;
      }, other);
      await window.keyboard.press('ControlOrMeta+KeyO');
      await expect(window.getByRole('contentinfo').getByText(/^Folder: /)).toHaveText('Folder: Other');

      // The microphone is refused without asking macOS, and Open Privacy Settings opens nothing.
      await window.keyboard.press('ControlOrMeta+KeyN');
      await window.getByRole('button', { name: 'Open Privacy Settings' }).click();
      await expect
        .poll(() => suppressed(app))
        .toEqual([
          { kind: 'folder-dialog', detail: 'Open Memo Folder' },
          { kind: 'folder-dialog', detail: 'Open Memo Folder' },
          { kind: 'microphone-prompt', detail: 'refused without asking' },
          { kind: 'open-external', detail: expect.stringContaining('x-apple.systempreferences:') as unknown },
        ]);
      expect(errors).toEqual([]);
    } finally {
      await closeApp(app, profile);
    }
    // Chromium writes a few files while it shuts down; the next headless run sweeps what is left.
    expect(existsSync(path.join(profile, 'voxlet-headless.pid')), 'the profile is marked for the sweep').toBe(
      true,
    );
    const next = await electron.launch({ cwd: DESKTOP, args: ['out/main.js', '--headless'] });
    const nextProfile = await next.evaluate(({ app }) => app.getPath('userData'));
    try {
      expect(existsSync(profile), 'the last run’s profile is swept').toBe(false);
    } finally {
      await closeApp(next, nextProfile);
      rmSync(nextProfile, { recursive: true, force: true });
    }
  });
});
