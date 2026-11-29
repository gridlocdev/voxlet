// Keyboard focus in the browser build (PRD §21): the app draws one focus ring from its own state, never the
// browser's, and the keyboard follows the selection. Fixture memos only.
import type { Page } from '@playwright/test';
import {
  commandMenu,
  expect,
  openApp,
  putMemos,
  runCommand,
  selectedRow,
  test,
  watchErrors,
} from './fixtures.ts';

const MEMOS = [
  { title: 'Groceries', created: '2026-11-17T09:15:00Z', seconds: 2 },
  { title: 'Song idea', created: '2026-11-02T21:05:00Z', seconds: 2 },
  { title: 'Café plans', created: '2026-10-30T08:00:00Z', seconds: 2 },
];
const rows = (page: Page) => page.getByRole('listbox', { name: 'Recordings' }).getByRole('option');
const memo = (page: Page, name: RegExp) => rows(page).filter({ hasText: name });

/**
 * What the focused element shows: whether it, or the box around it (the scrubber around its invisible input),
 * wears the app's ring (a 2px solid outline in the focus colour), and whether anything uses the browser's own.
 */
function focusShown(page: Page) {
  return page.evaluate(() => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--vx-focus)';
    document.body.append(probe);
    const ring = getComputedStyle(probe).color;
    probe.remove();
    const el = document.activeElement;
    let shown = false;
    for (let at: Element | null = el, up = 0; at && up < 3; at = at.parentElement, up++) {
      const s = getComputedStyle(at);
      if (s.outlineStyle === 'solid' && s.outlineWidth === '2px' && s.outlineColor === ring) shown = true;
    }
    const browserRing = [...document.querySelectorAll('*')].some(
      (e) => getComputedStyle(e).outlineStyle === 'auto',
    );
    const name =
      el === document.body
        ? ''
        : (el?.getAttribute('aria-label') ?? el?.textContent?.trim().slice(0, 30) ?? '');
    return { what: `${el?.tagName.toLowerCase()} ${name}`, shown, browserRing };
  });
}

/** Tabs through every stop until focus comes back round, checking each shows the app's ring and nothing else. */
async function tabThrough(page: Page, limit: number): Promise<string[]> {
  const seen: string[] = [];
  for (let i = 0; i < limit; i++) {
    await page.keyboard.press('Tab');
    const f = await focusShown(page);
    // Past the last stop, Tab leaves the page for the browser's own controls.
    if (f.what.startsWith('body')) {
      if (seen.length > 0) break;
      continue;
    }
    expect(f, f.what).toEqual({ what: f.what, shown: true, browserRing: false });
    if (seen.includes(f.what)) break;
    seen.push(f.what);
  }
  return seen;
}

/** How many of these elements wear a solid ring. */
const ringed = (items: ReturnType<typeof rows>) =>
  items.evaluateAll((els) => els.filter((e) => getComputedStyle(e).outlineStyle === 'solid').length);

/**
 * The selected row has the keyboard, and the only ring in the list while the keyboard is in use (`ring`); after a
 * click it has none, as no other control shows one after a click.
 */
async function focusOnSelection(page: Page, title: RegExp, ring = true): Promise<void> {
  await expect(selectedRow(page)).toHaveCount(1);
  await expect(selectedRow(page)).toContainText(title);
  await expect(selectedRow(page)).toBeFocused();
  expect(await ringed(rows(page))).toBe(ring ? 1 : 0);
}

test.describe('Keyboard focus', () => {
  for (const scheme of ['light', 'dark'] as const) {
    test(`every Tab stop shows the app’s focus ring and never the browser’s (${scheme})`, async ({
      page,
    }) => {
      const errors = watchErrors(page);
      await page.emulateMedia({ colorScheme: scheme });
      await openApp(page);
      await putMemos(page, MEMOS);
      const stops = await tabThrough(page, 40);
      expect(stops.some((s) => s.startsWith('div') && s.includes('Groceries'))).toBe(true);
      await runCommand(page, 'Settings');
      await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
      expect((await tabThrough(page, 20)).length).toBeGreaterThan(2);
      expect(errors).toEqual([]);
    });
  }

  test('↓ and ↑, clicks and the menu keys move the state and the focus together', async ({ page }) => {
    await openApp(page);
    await putMemos(page, MEMOS);
    await page.keyboard.press('ArrowDown');
    await focusOnSelection(page, /Groceries/);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await focusOnSelection(page, /Café plans/);
    await page.keyboard.press('ArrowUp');
    await focusOnSelection(page, /Song idea/);
    await memo(page, /Groceries/).click();
    await focusOnSelection(page, /Groceries/, false);

    await memo(page, /Song idea/).click({ button: 'right' });
    const menu = page.getByRole('menu', { name: 'Memo' });
    const current = menu.locator('[tabindex="0"]');
    await expect(current).toHaveCount(1);
    await expect(current).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(current).toHaveText('Rename');
    await expect(current).toBeFocused();
    await menu.getByRole('menuitem', { name: 'Move to Folder…' }).hover();
    await expect(current).toHaveText('Move to Folder…');
    await expect(current).toBeFocused();
    await page.keyboard.press('Escape');
    await focusOnSelection(page, /Song idea/);

    await runCommand(page, 'Settings');
    const appearance = page.getByRole('radiogroup', { name: 'Appearance' });
    const checked = appearance.locator('[aria-checked=true]');
    await expect(checked).toHaveText('Auto');
    await expect(checked).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(checked).toHaveText('Light');
    await expect(checked).toBeFocused();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.keyboard.press('Escape');
    await focusOnSelection(page, /Song idea/);
  });

  test('after a dialog, a deletion, an undo or a reload, the keyboard is on the selected row', async ({
    page,
  }) => {
    const errors = watchErrors(page);
    await openApp(page);
    await putMemos(page, MEMOS);
    await memo(page, /Song idea/).click();
    await page.keyboard.press('ControlOrMeta+Shift+KeyN');
    await page.getByRole('textbox', { name: 'Folder name' }).fill('Work');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: /^All Recordings/ }).click();
    for (const title of [/Groceries/, /Song idea/]) {
      await memo(page, title).click();
      await page.keyboard.press('ControlOrMeta+Shift+KeyM');
      await page.keyboard.type('Work');
      await page.keyboard.press('Enter');
      await expect(page.getByRole('contentinfo')).toContainText('to “Work”');
    }
    await page.getByRole('button', { name: /^Work/ }).click();
    await expect(rows(page)).toHaveCount(2);

    // The selected row leaves the folder while the picker is open: the keyboard lands on the row now current.
    await memo(page, /Groceries/).click();
    await page.keyboard.press('ControlOrMeta+Shift+KeyM');
    await page.keyboard.type('Unfiled');
    await page.keyboard.press('Enter');
    await expect(rows(page)).toHaveCount(1);
    await focusOnSelection(page, /Song idea/);

    // The focused row is deleted: the keyboard goes to the selection that replaces it, and Undo keeps them together.
    await page.getByRole('button', { name: /^All Recordings/ }).click();
    await memo(page, /Song idea/).click();
    await memo(page, /Song idea/).click({ button: 'right' });
    await page.getByRole('menu', { name: 'Memo' }).getByRole('menuitem', { name: 'Delete' }).click();
    await expect(rows(page)).toHaveCount(2);
    await focusOnSelection(page, /Café plans/, false);
    await page.keyboard.press('ControlOrMeta+KeyZ');
    await expect(rows(page)).toHaveCount(3);
    await page.keyboard.press('ArrowDown');
    await expect(selectedRow(page)).toBeFocused();

    // After a reload nothing is selected; Tab into the list selects the row it lands on.
    await page.reload();
    await expect(rows(page)).toHaveCount(3);
    await rows(page).first().focus();
    await focusOnSelection(page, /Groceries/);
    expect(errors).toEqual([]);
  });
  test('a dialog that opens as another closes keeps the keyboard, and Escape closes it', async ({ page }) => {
    const errors = watchErrors(page);
    await openApp(page);
    await putMemos(page, MEMOS);
    await memo(page, /Song idea/).click();
    await runCommand(page, 'Settings');
    await expect(
      page.getByRole('radiogroup', { name: 'Appearance' }).locator('[aria-checked=true]'),
    ).toBeFocused();
    // Escape and ⌘K in one go, so Settings closes and the command menu opens in the same update.
    await page.evaluate((mac) => {
      const key = (target: EventTarget, init: KeyboardEventInit) =>
        target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
      key(document.activeElement ?? document.body, { key: 'Escape', code: 'Escape' });
      key(document.activeElement ?? document.body, { key: 'k', code: 'KeyK', metaKey: mac, ctrlKey: !mac });
    }, process.platform === 'darwin');
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeHidden();
    await expect(commandMenu(page).getByRole('combobox')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(commandMenu(page)).toBeHidden();
    await focusOnSelection(page, /Song idea/);
    expect(errors).toEqual([]);
  });

  test('the sidebar places are one Tab stop, and ↑ ↓ show the place above or below', async ({ page }) => {
    const errors = watchErrors(page);
    await openApp(page);
    await putMemos(page, MEMOS);
    await page.keyboard.press('ControlOrMeta+Shift+KeyN');
    await page.getByRole('textbox', { name: 'Folder name' }).fill('Work');
    await page.keyboard.press('Enter');
    const places = page.getByRole('navigation', { name: 'Folders' }).getByRole('list');
    const current = places.locator('[aria-current=true]');
    await places.getByRole('button', { name: /^All Recordings/ }).click();
    await expect(places.locator('[tabindex="0"]')).toHaveCount(1);
    await expect(current).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(current).toContainText('Unfiled');
    await expect(current).toBeFocused();
    expect(await focusShown(page)).toMatchObject({ shown: true, browserRing: false });
    await page.keyboard.press('End');
    await expect(current).toContainText('Work');
    await expect(current).toBeFocused();
    await expect(rows(page)).toHaveCount(0);
    await page.keyboard.press('Home');
    await expect(current).toContainText('All Recordings');
    await expect(rows(page)).toHaveCount(3);
    // The arrows moved the place, not the memo list behind it.
    await expect(selectedRow(page)).toHaveCount(0);
    // Tab leaves the places in one step.
    await page.keyboard.press('Tab');
    expect((await focusShown(page)).what).not.toMatch(/Unfiled|Work/);
    expect(errors).toEqual([]);
  });

  test('a menu’s current item and the dialog box itself show the ring while they have the keyboard', async ({
    page,
  }) => {
    const errors = watchErrors(page);
    await openApp(page);
    await putMemos(page, MEMOS);
    await memo(page, /Song idea/).click({ button: 'right' });
    const menu = page.getByRole('menu', { name: 'Memo' });
    const items = menu.getByRole('menuitem');
    // Opened with the mouse: the highlight shows where the keyboard is, without a ring.
    await expect(menu.locator('[tabindex="0"]')).toBeFocused();
    expect(await ringed(items)).toBe(0);
    await page.keyboard.press('ArrowDown');
    await expect(menu.locator('[tabindex="0"]')).toBeFocused();
    expect(await ringed(items)).toBe(1);
    expect(await focusShown(page)).toMatchObject({ shown: true, browserRing: false });
    await page.keyboard.press('Escape');
    await focusOnSelection(page, /Song idea/);

    await runCommand(page, 'Settings');
    const settings = page.getByRole('dialog', { name: 'Settings' });
    await settings.getByRole('heading', { name: 'Settings' }).click();
    await expect(settings).toBeFocused();
    expect(await focusShown(page)).toMatchObject({ shown: true, browserRing: false });
    await page.keyboard.press('Tab');
    await expect(settings).not.toBeFocused();
    expect(errors).toEqual([]);
  });

  test('with reduced motion, a popup opened from the keyboard gets the keyboard at once and Escape closes it', async ({
    page,
  }) => {
    const errors = watchErrors(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openApp(page);
    await putMemos(page, MEMOS);
    await page.keyboard.press('ArrowDown');
    await focusOnSelection(page, /Groceries/);
    // Nothing waits for a transition: each popup is visible and focused as soon as it opens.
    await page.keyboard.press('ControlOrMeta+KeyK');
    await expect(commandMenu(page).getByRole('combobox')).toBeFocused({ timeout: 500 });
    // No element transitions at all, not even for a moment: a short one still animates every property, and a
    // popup whose visibility is still on its way can't take the keyboard.
    const timed = await page.evaluate(() =>
      [...document.querySelectorAll('*')]
        .filter((e) =>
          getComputedStyle(e)
            .transitionDuration.split(', ')
            .some((d) => d !== '0s'),
        )
        .map((e) => e.className || e.tagName),
    );
    expect(timed).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(commandMenu(page)).toBeHidden({ timeout: 500 });
    await focusOnSelection(page, /Groceries/);
    await page.keyboard.press('ControlOrMeta+Shift+KeyM');
    await expect(page.getByRole('dialog', { name: 'Move to Folder' }).getByRole('combobox')).toBeFocused({
      timeout: 500,
    });
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Move to Folder' })).toBeHidden({ timeout: 500 });
    await page.keyboard.press('ControlOrMeta+Comma');
    await expect(
      page.getByRole('radiogroup', { name: 'Appearance' }).locator('[aria-checked=true]'),
    ).toBeFocused({
      timeout: 500,
    });
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeHidden({ timeout: 500 });
    await focusOnSelection(page, /Groceries/);
    // The selection survives every Escape: each one closed its popup instead of reaching the list.
    await expect(selectedRow(page)).toHaveCount(1);
    expect(errors).toEqual([]);
  });
});
