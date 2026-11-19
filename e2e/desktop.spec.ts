// Desktop smoke test: the built Electron app starts headless (no window, Dock icon or system dialog) on a throwaway
// profile, asks for a memo folder once and lists the memos in it. `just e2e-desktop` builds it first. Headless,
// the app never asks macOS for the microphone, so this can't record from a real one.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from '@playwright/test';
import { memoJson, toneWav } from './audio.ts';
import { expect, test, waitForApp, watchErrors } from './fixtures.ts';

const DESKTOP = fileURLToPath(new URL('../apps/desktop', import.meta.url));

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
        await expect(window.locator('.vx-status')).toContainText('Voxlet can’t use the microphone.');
        await expect(window.getByRole('button', { name: 'Open Privacy Settings' })).toBeVisible();
        expect(errors).toEqual([]);
      } finally {
        await app.close();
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
        await expect(window.locator('.vx-status .vx-where'), 'the folder is remembered').toHaveText('Voxlet');
        await window.getByText('Standup notes').click();
        await expect(window.locator('.vx-player-title')).toHaveText('Standup notes');
        await window.keyboard.press('Space');
        await expect(window.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
        expect(errors).toEqual([]);
      } finally {
        await again.close();
      }
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
});
