// Shared scenario setup. Each test gets a fresh browser context, so the browser's private folder starts empty;
// `putMemos` fills it with generated memos. Every page runs on a clock that starts at NOW and keeps going.
import { expect, test as base, type Page } from '@playwright/test';
import { memoJson, toneWav } from './audio.ts';
import { NOW } from './server.ts';

export { expect };
export { NOW } from './server.ts';

export const test = base.extend({
  page: async ({ page }, use) => {
    await page.clock.install({ time: NOW });
    await use(page);
  },
});

/** Open the app the way a user does, and wait until it has read its folder. */
export async function openApp(page: Page): Promise<void> {
  await page.goto('/');
  await waitForApp(page);
}

/** The app has drawn and read the folder: the list shows memos or says there are none. */
export async function waitForApp(page: Page): Promise<void> {
  await page
    .getByRole('listbox', { name: 'Recordings' })
    .or(page.getByRole('main').getByRole('paragraph'))
    .first()
    .waitFor();
}

/** Collect what went wrong on the page: uncaught errors, console errors and failed requests. */
export function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource'))
      errors.push(message.text());
  });
  page.on('response', (response) => {
    if (response.status() >= 400)
      errors.push(`${response.status()} ${response.request().method()} ${response.url()}`);
  });
  return errors;
}

/** The memo list's selected row: while the keyboard is in the list, it has the focus. */
export const selectedRow = (page: Page) =>
  page.getByRole('listbox', { name: 'Recordings' }).getByRole('option', { selected: true });

/** The ⌘K menu: a dialog named "Command menu" holding a combobox, with an option for each entry. */
export const commandMenu = (page: Page) => page.getByRole('dialog', { name: 'Command menu' });

/** Run a command from ⌘K by its name, typing the way a person does. */
export async function runCommand(page: Page, name: string): Promise<void> {
  await page.keyboard.press('ControlOrMeta+KeyK');
  const menu = commandMenu(page);
  await expect(menu.getByRole('combobox')).toBeFocused();
  await page.keyboard.type(name);
  await page.keyboard.press('Enter');
  await expect(menu).toBeHidden();
}

/** A memo made up for a scenario: a generated tone and its metadata. */
export interface FixtureMemo {
  readonly title: string;
  /** ISO 8601, UTC; also the file name's date and time. */
  readonly created: string;
  readonly seconds: number;
  /** Seconds of silence in the tone, from and to. */
  readonly quiet?: readonly [number, number];
}

/** Puts memos in the browser's private folder, where the browser build keeps them, then reloads. */
export async function putMemos(page: Page, memos: readonly FixtureMemo[]): Promise<void> {
  const files = memos.flatMap((m, i) => {
    const d = new Date(m.created);
    const pad = (n: number) => String(n).padStart(2, '0');
    const base = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}${pad(d.getUTCMinutes())} ${m.title}`;
    const audio = `${base}.wav`;
    const id = `m_${d.toISOString().replace(/[-:]|\.\d+/g, '')}_${String(i).padStart(6, '0')}`;
    return [
      { name: audio, bytes: [...toneWav(m.seconds, m.quiet)] },
      {
        name: `${base}.json`,
        bytes: [
          ...new TextEncoder().encode(
            memoJson({ title: m.title, created: m.created, durationMs: m.seconds * 1000, audio, id }),
          ),
        ],
      },
    ];
  });
  await page.evaluate(async (files) => {
    const root = await navigator.storage.getDirectory();
    const folder = await root.getDirectoryHandle('memos', { create: true });
    for (const f of files) {
      const w = await (await folder.getFileHandle(f.name, { create: true })).createWritable();
      await w.write(new Uint8Array(f.bytes));
      await w.close();
    }
  }, files);
  await page.reload();
  await waitForApp(page);
}

/** The names in the browser's private memo folder. */
export const privateNames = (page: Page) =>
  page.evaluate(async () => {
    const folder = await (
      await navigator.storage.getDirectory()
    ).getDirectoryHandle('memos', { create: true });
    const names: string[] = [];
    for await (const name of (folder as unknown as { keys(): AsyncIterable<string> }).keys())
      names.push(name);
    return names.sort();
  });

/** A text file in the browser's private memo folder. */
export const privateText = (page: Page, name: string) =>
  page.evaluate(async (name) => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('memos');
    return (await (await folder.getFileHandle(name)).getFile()).text();
  }, name);
