// Rename in place, delete with Undo, and Recently Deleted in the browser build (PRD §8, §9, §13), on fixture memos.
import type { Page } from '@playwright/test';
import { expect, openApp, putMemos, test } from './fixtures.ts';

const MEMOS = [
  { title: 'Groceries', created: '2026-11-17T09:15:00Z', seconds: 4 },
  { title: 'Song idea', created: '2026-11-02T21:05:00Z', seconds: 3 },
];
const memo = (page: Page, name: RegExp) => page.getByRole('option', { name });

test.describe('Editing memos', () => {
  test('Enter renames in place; Escape cancels; ⌘Z undoes', async ({ page }) => {
    await openApp(page);
    await putMemos(page, MEMOS);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    const field = page.getByRole('textbox', { name: 'Title' });
    await expect(field).toBeFocused();
    await field.fill('Shopping list');
    await page.keyboard.press('Enter');
    await expect(memo(page, /Shopping list/)).toBeVisible();
    await expect(page.locator('.vx-memos')).toBeFocused();

    await page.keyboard.press('Enter');
    await page.getByRole('textbox', { name: 'Title' }).fill('Never mind');
    await page.keyboard.press('Escape');
    await expect(memo(page, /Shopping list/)).toBeVisible();

    await page.keyboard.press('ControlOrMeta+KeyZ');
    await expect(memo(page, /Groceries/)).toBeVisible();
  });

  test('⌘⌫ deletes; Undo in the notice brings it back; Recently Deleted recovers', async ({ page }) => {
    await openApp(page);
    await putMemos(page, MEMOS);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ControlOrMeta+Backspace');
    await expect(page.locator('.vx-status')).toContainText('Deleted “Groceries”.');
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
    await dialog.getByRole('button', { name: 'Recover' }).click();
    await expect(dialog).toContainText('Nothing deleted');
    await page.keyboard.press('Escape');
    await expect(memo(page, /Groceries/)).toBeVisible();
  });
});
