// Folders in the sidebar and search over the list in the browser build (PRD §6.1, §11, §16), on fixture memos.
import type { Page } from '@playwright/test';
import { expect, openApp, putMemos, runCommand, selectedRow, test, watchErrors } from './fixtures.ts';

const MEMOS = [
  { title: 'Groceries', created: '2026-11-17T09:15:00Z', seconds: 2 },
  { title: 'Song idea', created: '2026-11-02T21:05:00Z', seconds: 2 },
  { title: 'Café plans', created: '2026-10-30T08:00:00Z', seconds: 2 },
];
const rows = (page: Page) => page.getByRole('listbox', { name: 'Recordings' }).getByRole('option');
const memo = (page: Page, name: RegExp) => rows(page).filter({ hasText: name });
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Folders' });
const place = (page: Page, name: string | RegExp) => sidebar(page).getByRole('button', { name });

test.describe('Folders and search', () => {
  test('⇧⌘N makes a folder named in place; ⇧⌘M and dragging move memos into it', async ({ page }) => {
    const errors = watchErrors(page);
    await openApp(page);
    await putMemos(page, MEMOS);
    await page.keyboard.press('ControlOrMeta+Shift+KeyN');
    const field = page.getByRole('textbox', { name: 'Folder name' });
    await expect(field).toBeFocused();
    await field.fill('Work');
    await page.keyboard.press('Enter');
    await expect(place(page, /^Work/)).toHaveAttribute('aria-current', 'true');
    await expect(page.getByRole('main')).toContainText('No recordings here');

    await place(page, /^All Recordings/).click();
    await memo(page, /Groceries/).click();
    await page.keyboard.press('ControlOrMeta+Shift+KeyM');
    const picker = page.getByRole('combobox', { name: 'Move to folder…' });
    await expect(picker).toBeFocused();
    await page.keyboard.type('wor');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('contentinfo')).toContainText('Moved “Groceries” to “Work”.');

    await memo(page, /Song idea/).dragTo(place(page, /^Work/));
    await expect(page.getByRole('contentinfo')).toContainText('Moved “Song idea” to “Work”.');
    await place(page, /^Work/).click();
    await expect(rows(page)).toHaveCount(2);
    await place(page, /^Unfiled/).click();
    await expect(rows(page)).toHaveCount(1);
    await expect(memo(page, /Café plans/)).toBeVisible();

    await page.keyboard.press('ControlOrMeta+KeyZ');
    await expect(rows(page)).toHaveCount(2);
    expect(errors).toEqual([]);
  });

  test('Rename Folder: a double-click in the sidebar or ⌘K renames the folder shown', async ({ page }) => {
    const errors = watchErrors(page);
    await openApp(page);
    await putMemos(page, MEMOS);
    await page.keyboard.press('ControlOrMeta+Shift+KeyN');
    await page.getByRole('textbox', { name: 'Folder name' }).fill('Work');
    await page.keyboard.press('Enter');
    await expect(place(page, /^Work/)).toHaveAttribute('aria-current', 'true');

    await place(page, /^Work/).dblclick();
    const field = page.getByRole('textbox', { name: 'Folder name' });
    await expect(field).toBeFocused();
    await field.fill('Errands');
    await page.keyboard.press('Enter');
    await expect(place(page, /^Errands/)).toHaveAttribute('aria-current', 'true');
    await expect(place(page, /^Work/)).toHaveCount(0);

    await runCommand(page, 'Rename Folder');
    await page.getByRole('textbox', { name: 'Folder name' }).fill('Chores');
    await page.keyboard.press('Enter');
    await expect(place(page, /^Chores/)).toHaveAttribute('aria-current', 'true');
    expect(errors).toEqual([]);
  });

  test('Move to Folder… with a new name makes that folder', async ({ page }) => {
    const errors = watchErrors(page);
    await openApp(page);
    await putMemos(page, MEMOS);
    await memo(page, /Groceries/).click();
    await page.keyboard.press('ControlOrMeta+Shift+KeyM');
    // With no folders yet, the empty picker says so rather than "No matches".
    await expect(page.getByText('No folders yet. Type a name to make one.')).toBeVisible();
    await page.getByRole('combobox', { name: 'Move to folder…' }).fill('Errands');
    await expect(page.getByRole('option', { name: 'New Folder “Errands”' })).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('contentinfo')).toContainText('Moved “Groceries” to “Errands”.');
    await place(page, /^Errands/).click();
    await expect(rows(page)).toHaveCount(1);
    await expect(memo(page, /Groceries/)).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('Delete Folder asks, sends its memos to Recently Deleted, and Undo brings it back', async ({
    page,
  }) => {
    await openApp(page);
    await putMemos(page, MEMOS);
    await page.keyboard.press('ControlOrMeta+Shift+KeyN');
    await page.getByRole('textbox', { name: 'Folder name' }).fill('Work');
    await page.keyboard.press('Enter');
    await place(page, /^All Recordings/).click();
    await memo(page, /Groceries/).dragTo(place(page, /^Work/));
    await expect(page.getByRole('contentinfo')).toContainText('Moved “Groceries”');
    await place(page, /^Work/).click();

    await runCommand(page, 'Delete Folder');
    const ask = page.getByRole('dialog', { name: 'Delete “Work” and its 1 recording?' });
    await expect(ask).toBeVisible();
    // ⌘↩ never presses a button that deletes.
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(ask).toBeVisible();
    await expect(place(page, /^Work/)).toHaveCount(1);
    await ask.getByRole('button', { name: 'Delete' }).click();
    await expect(place(page, /^Work/)).toHaveCount(0);
    await expect(page.getByRole('contentinfo')).toContainText('Deleted “Work”.');
    await expect(rows(page)).toHaveCount(2);

    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(place(page, /^Work/)).toHaveAttribute('aria-current', 'true');
    await expect(memo(page, /Groceries/)).toBeVisible();
  });

  test('⌘F searches the list by every word, without case or accents; Escape clears it', async ({ page }) => {
    await openApp(page);
    await putMemos(page, MEMOS);
    await page.keyboard.press('ControlOrMeta+KeyF');
    const search = page.getByRole('searchbox', { name: 'Search recordings' });
    await expect(search).toBeFocused();
    await page.keyboard.type('CAFE');
    await expect(rows(page)).toHaveCount(1);
    await expect(memo(page, /Café plans/)).toBeVisible();
    await search.fill('idea zebra');
    await expect(page.getByRole('main')).toContainText('No recordings match “idea zebra”.');
    await page.keyboard.press('Escape');
    await expect(search).toHaveValue('');
    await expect(rows(page)).toHaveCount(3);
    await expect(selectedRow(page)).toBeFocused();

    await page.keyboard.press('ControlOrMeta+Shift+KeyS');
    await expect(sidebar(page)).toHaveCount(0);
    await page.keyboard.press('ControlOrMeta+Shift+KeyS');
    await expect(sidebar(page)).toBeVisible();
  });
});

test.describe('Folders and search', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 375, height: 812 } });

  test('an empty list on a touch phone points to the record button, not a key', async ({ page }) => {
    await openApp(page);
    await expect(page.getByRole('main')).toHaveText('No recordings. Tap the record button to record.');
  });
});
