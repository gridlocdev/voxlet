// Opening a folder in a browser without the folder picker, as in Firefox and Safari (PRD §18): the folder file
// input hands over a read-only snapshot. Chromium accepts a folder for that input, so this runs in Chromium with
// showDirectoryPicker taken away. The folder is generated fixture memos.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { memoJson, toneWav } from './audio.ts';
import { commandMenu, expect, openApp, putMemos, runCommand, test, watchErrors } from './fixtures.ts';
import { ROOT } from './server.ts';

const FOLDER = `${ROOT}.e2e-results/picked/Family Memos`;

/** Writes a memo's audio and metadata into `dir`. */
function writeMemo(dir: string, title: string, created: string, id: string): void {
  const base = `${created.slice(0, 10)} ${created.slice(11, 13)}${created.slice(14, 16)} ${title}`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/${base}.wav`, toneWav(2));
  writeFileSync(
    `${dir}/${base}.json`,
    memoJson({ title, created, durationMs: 2000, audio: `${base}.wav`, id }),
  );
}

const rows = (page: Page) => page.getByRole('listbox', { name: 'Recordings' }).getByRole('option');

test.describe('Memo folders in the browser', () => {
  test.beforeAll(() => {
    rmSync(FOLDER, { recursive: true, force: true });
    writeMemo(FOLDER, 'Bedtime story', '2026-11-16T20:00:00Z', 'm_20261116T200000Z_000001');
    writeMemo(`${FOLDER}/Trips`, 'Lake walk', '2026-11-10T11:30:00Z', 'm_20261110T113000Z_000002');
    writeFileSync(`${FOLDER}/.DS_Store`, 'junk');
  });

  test('opens read-only: memos play, writes are off with the reason, and the browser’s own memos come back', async ({
    page,
  }) => {
    const errors = watchErrors(page);
    await page.addInitScript(() => {
      Object.defineProperty(window, 'showDirectoryPicker', { value: undefined });
    });
    await openApp(page);
    await putMemos(page, [{ title: 'Groceries', created: '2026-11-17T09:15:00Z', seconds: 2 }]);
    await expect(rows(page)).toHaveCount(1);

    const chooser = page.waitForEvent('filechooser');
    await runCommand(page, 'Open Memo Folder');
    await (await chooser).setFiles(FOLDER);

    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Family Memos');
    await expect(rows(page)).toHaveCount(2);
    await expect(page.getByRole('contentinfo')).toContainText('open read-only');
    const record = page.getByRole('button', { name: 'New Recording' });
    await expect(record).toBeDisabled();
    await expect(record).toHaveAttribute('title', /read-only/);

    // Listening works: select a memo and play it.
    await rows(page).filter({ hasText: 'Lake walk' }).click();
    await page.keyboard.press('Space');
    await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
    await page.keyboard.press('Space');

    // Writes are off and say why; double-clicking a title edits nothing.
    await page.keyboard.press('ControlOrMeta+KeyK');
    await page.keyboard.type('Rename');
    const rename = commandMenu(page).getByRole('option', { name: /^Rename The folder/ });
    await expect(rename).toHaveAttribute('aria-disabled', 'true');
    await expect(rename).toContainText('The folder is open read-only');
    await page.keyboard.press('Escape');
    await rows(page).filter({ hasText: 'Lake walk' }).getByText('Lake walk').dblclick();
    await expect(page.getByRole('textbox', { name: 'Title' })).toHaveCount(0);
    await page.keyboard.press('ControlOrMeta+Backspace');
    await expect(rows(page)).toHaveCount(2);

    await runCommand(page, 'Use Memos in This Browser');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('This browser');
    await expect(rows(page)).toHaveCount(1);
    await expect(record).toBeEnabled();
    expect(errors).toEqual([]);
  });
});
