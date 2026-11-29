// Rename in place, delete with Undo, and Recently Deleted in the browser build (PRD §8, §9, §13), on fixture memos.
import type { Page } from '@playwright/test';
import { expect, openApp, putMemos, selectedRow, test, watchErrors } from './fixtures.ts';

const MEMOS = [
  { title: 'Groceries', created: '2026-11-17T09:15:00Z', seconds: 4 },
  { title: 'Song idea', created: '2026-11-02T21:05:00Z', seconds: 3 },
];
const memo = (page: Page, name: RegExp) => page.getByRole('option', { name });

test.describe('Editing memos', () => {
  test('Enter renames in place; Escape cancels; ⌘Z undoes and ⇧⌘Z redoes', async ({ page }) => {
    await openApp(page);
    await putMemos(page, MEMOS);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    const field = page.getByRole('textbox', { name: 'Title' });
    await expect(field).toBeFocused();
    await field.fill('Shopping list');
    await page.keyboard.press('Enter');
    await expect(memo(page, /Shopping list/)).toBeVisible();
    await expect(selectedRow(page)).toBeFocused();

    await page.keyboard.press('Enter');
    await page.getByRole('textbox', { name: 'Title' }).fill('Never mind');
    await page.keyboard.press('Escape');
    await expect(memo(page, /Shopping list/)).toBeVisible();

    await page.keyboard.press('ControlOrMeta+KeyZ');
    await expect(memo(page, /Groceries/)).toBeVisible();
    await page.keyboard.press('ControlOrMeta+Shift+KeyZ');
    await expect(memo(page, /Shopping list/)).toBeVisible();
  });

  test('a row’s right-click menu runs commands on that memo', async ({ page }) => {
    await openApp(page);
    await putMemos(page, MEMOS);
    await memo(page, /Song idea/).click({ button: 'right' });
    const menu = page.getByRole('menu', { name: 'Memo' });
    await expect(menu.getByRole('menuitem', { name: 'Play / Pause' })).toBeFocused();
    await expect(memo(page, /Song idea/)).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(selectedRow(page)).toBeFocused();

    await memo(page, /Song idea/).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Rename' }).click();
    const field = page.getByRole('textbox', { name: 'Title' });
    await expect(field).toBeFocused();
    await field.fill('Chorus');
    await page.keyboard.press('Enter');
    await expect(memo(page, /Chorus/)).toBeVisible();
  });

  test('⌘⌫ deletes; Undo in the notice brings it back; Recently Deleted recovers', async ({ page }) => {
    await openApp(page);
    await putMemos(page, MEMOS);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ControlOrMeta+Backspace');
    await expect(page.getByRole('contentinfo')).toContainText('Deleted “Groceries”.');
    await expect(memo(page, /Groceries/)).toHaveCount(0);
    await expect(memo(page, /Song idea/)).toHaveAttribute('aria-selected', 'true');
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(memo(page, /Groceries/)).toBeVisible();

    await page.keyboard.press('ControlOrMeta+Backspace');
    await page.keyboard.press('ControlOrMeta+KeyK');
    // The field takes the keyboard a frame after the menu shows.
    await expect(page.getByRole('combobox', { name: 'Type a command…' })).toBeFocused();
    await page.keyboard.type('Recently Deleted');
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Recently Deleted' });
    await expect(dialog).toContainText('Groceries');
    await expect(dialog).toContainText('Deleted memos stay here for 30 days, then go for good.');
    await dialog.getByRole('button', { name: 'Recover' }).click();
    await expect(dialog).toContainText('Nothing deleted');
    await page.keyboard.press('Escape');
    await expect(memo(page, /Groceries/)).toBeVisible();
  });

  test('⇧F10 on a row opens its menu, with the keyboard in it', async ({ page }) => {
    await openApp(page);
    await putMemos(page, MEMOS);
    await memo(page, /Groceries/).click();
    await page.keyboard.press('Shift+F10');
    const menu = page.getByRole('menu', { name: 'Memo' });
    await expect(menu).toBeVisible();
    await expect(menu.locator(':focus')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(memo(page, /Groceries/)).toBeFocused();
  });

  test('⌘T trims a recording between the handles; ⌘Z puts the audio back', async ({ page }) => {
    const errors = watchErrors(page);
    await openApp(page);
    await page.keyboard.press('ControlOrMeta+KeyN');
    await expect(page.getByRole('timer', { name: 'Recording time' })).toHaveText('0:03', { timeout: 6000 });
    await page.keyboard.press('ControlOrMeta+KeyN');
    await expect(page.getByRole('contentinfo')).toContainText('Saved “New Recording”.');
    const length = page.getByRole('option', { name: /New Recording/ }).getByText(/^0:\d\d$/);
    await expect(length).toHaveText('0:03');

    await page.keyboard.press('ControlOrMeta+KeyT');
    const view = page.getByRole('region', { name: 'Trim' });
    await expect(view).toBeVisible();
    await expect(view.getByRole('slider', { name: 'Start' })).toBeFocused();
    await view.getByRole('slider', { name: 'Start' }).fill('1500');
    await view.getByRole('button', { name: 'Trim' }).click();
    await expect(page.getByRole('contentinfo')).toContainText('Trimmed “New Recording”.');
    await expect(view).toHaveCount(0);
    await expect(length).not.toHaveText('0:03');
    const trash = await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const dir = await (
        await (await root.getDirectoryHandle('memos')).getDirectoryHandle('.voxlet')
      ).getDirectoryHandle('trash');
      const names: string[] = [];
      for await (const name of (dir as unknown as { keys(): AsyncIterable<string> }).keys()) names.push(name);
      return names;
    });
    expect(trash.some((n) => /^.* New Recording \(before trim \d{4}-\d\d-\d\d-\d{6}\)\.webm$/.test(n))).toBe(
      true,
    );

    await page.keyboard.press('ControlOrMeta+KeyZ');
    await expect(length).toHaveText('0:03');
    expect(errors).toEqual([]);
  });

  test('Trim is off for other formats, and its menu item says why', async ({ page }) => {
    await openApp(page);
    await putMemos(page, MEMOS);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ControlOrMeta+KeyT');
    await expect(page.getByRole('region', { name: 'Trim' })).toHaveCount(0);
    await page.keyboard.press('Shift+F10');
    const trim = page.getByRole('menu', { name: 'Memo' }).getByRole('menuitemcheckbox', { name: 'Trim…' });
    await expect(trim).toBeDisabled();
    await expect(trim).toHaveAttribute('title', 'Trim works on WebM memos');
  });
});
