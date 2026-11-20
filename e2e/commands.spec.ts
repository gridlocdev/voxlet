// The command menu, the Keyboard Shortcuts window and Settings (PRD §16, §17).
import { commandMenu, expect, openApp, runCommand, test, watchErrors } from './fixtures.ts';

test.describe('Command menu and shortcuts', () => {
  test('starts with no errors in the console', async ({ page }) => {
    const errors = watchErrors(page);
    await openApp(page);
    await page.clock.runFor(60_000);
    expect(errors).toEqual([]);
  });

  test('the command menu runs a command', async ({ page }) => {
    await openApp(page);
    await runCommand(page, 'Settings');
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
  });

  test('the command menu closes with Escape and gives the keyboard back', async ({ page }) => {
    await openApp(page);
    await page.keyboard.press('ControlOrMeta+KeyK');
    await expect(commandMenu(page).getByRole('combobox')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(commandMenu(page)).toBeHidden();
    await page.keyboard.press('ControlOrMeta+Comma');
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
  });

  test('keys typed right after ⌘K reach its field', async ({ page }) => {
    await openApp(page);
    // No wait for the field: a person types straight on, and the first letters must not be lost.
    await page.keyboard.press('ControlOrMeta+KeyK');
    await page.keyboard.type('Settings');
    await expect(commandMenu(page).getByRole('combobox')).toHaveValue('Settings');
  });

  test('the Keyboard Shortcuts window lists the shortcuts', async ({ page }) => {
    await openApp(page);
    await page.keyboard.press('ControlOrMeta+Slash');
    const dialog = page.getByRole('dialog', { name: 'Keyboard Shortcuts' });
    await expect(dialog).toContainText('Recording');
    await expect(dialog).toContainText('Back 15 Seconds');
    await page.keyboard.press('ControlOrMeta+Slash');
    await expect(dialog).toBeHidden();
  });

  test('a recording can’t start while a dialog is open', async ({ page }) => {
    await openApp(page);
    await page.keyboard.press('ControlOrMeta+Slash');
    await page.keyboard.press('ControlOrMeta+KeyN');
    await expect(page.getByRole('button', { name: 'Stop Recording' })).toHaveCount(0);
  });

  test('Settings switches to dark and keeps it', async ({ page }) => {
    await openApp(page);
    await page.keyboard.press('ControlOrMeta+Comma');
    await page.getByRole('radio', { name: 'Dark' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  });
});
