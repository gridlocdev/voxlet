// The NAS server (PRD §19): the built server over a throwaway folder of generated memos, serving the built client.
// The page asks for the token once, then lists, plays and renames memos in the server's folder.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { memoJson, toneWav } from './audio.ts';
import { expect, test, waitForApp, watchErrors } from './fixtures.ts';
import { NAS_PORT, ROOT } from './server.ts';

const URL = `http://127.0.0.1:${NAS_PORT}/`;
const TOKEN = 'e2e-token';
let dir: string;
let server: ChildProcess;

test.beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'voxlet-nas-e2e-'));
  const base = '2026-11-16 1840 Call back the plumber';
  writeFileSync(path.join(dir, `${base}.wav`), toneWav(3));
  writeFileSync(
    path.join(dir, `${base}.json`),
    memoJson({
      title: 'Call back the plumber',
      created: '2026-11-16T18:40:00Z',
      durationMs: 3000,
      audio: `${base}.wav`,
      id: 'm_nas1',
    }),
  );
  server = spawn(process.execPath, ['apps/server/out/main.js', '--dir', dir, '--port', String(NAS_PORT)], {
    cwd: ROOT,
    env: { ...process.env, VOXLET_HOST: '127.0.0.1', VOXLET_TOKEN: TOKEN },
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

test.describe('NAS server', () => {
  test('asks for the token once, then renames a memo in the server’s folder', async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto(URL);
    const prompt = page.getByRole('dialog', { name: /on this server/ });
    // ⌘↩ presses Open from the field, and does nothing while Open is greyed out.
    await expect(prompt.getByLabel('The server’s token (VOXLET_TOKEN)')).toBeFocused();
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(prompt).toBeVisible();
    await prompt.getByLabel('The server’s token (VOXLET_TOKEN)').fill(TOKEN);
    await page.keyboard.press('ControlOrMeta+Enter');
    await waitForApp(page);
    const row = page.getByRole('option', { name: /Call back the plumber/ });
    await expect(row).toBeVisible();

    await row.click();
    await page.keyboard.press('Enter');
    await page.getByRole('textbox', { name: 'Title' }).fill('Plumber on Friday');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('option', { name: /Plumber on Friday/ })).toBeVisible();
    await expect
      .poll(() =>
        readdirSync(dir)
          .filter((n) => !n.startsWith('.'))
          .sort(),
      )
      .toEqual(['2026-11-16 1840 Plumber on Friday.json', '2026-11-16 1840 Plumber on Friday.wav']);

    // The browser kept the token: a reload goes straight to the list.
    await page.reload();
    await expect(page.getByRole('option', { name: /Plumber on Friday/ })).toBeVisible();
    expect(errors).toEqual([]);
  });
});
