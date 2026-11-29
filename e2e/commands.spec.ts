// The command menu, the Keyboard Shortcuts window and Settings (PRD §16, §17).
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

test.describe('Command menu and shortcuts', () => {
  test('starts with no errors in the console', async ({ page }) => {
    const errors = watchErrors(page);
    await openApp(page);
    await page.clock.runFor(60_000);
    expect(errors).toEqual([]);
  });

  test('dropdowns draw their own chevron, with room for it on the right', async ({ page }) => {
    await openApp(page);
    await runCommand(page, 'Settings');
    const look = await page
      .getByRole('dialog', { name: 'Settings' })
      .getByRole('combobox')
      .first()
      .evaluate((el) => {
        const css = getComputedStyle(el);
        return {
          appearance: css.appearance,
          chevron: css.backgroundImage.includes('svg'),
          room:
            parseFloat(css.paddingRight) -
            parseFloat(css.backgroundSize) -
            parseFloat(/[\d.]+px/.exec(css.backgroundPositionX)?.[0] ?? 'NaN'),
        };
      });
    expect(look.appearance).toBe('none');
    expect(look.chevron).toBe(true);
    expect(look.room).toBeGreaterThan(0);
  });

  test('⌘↩ presses a dialog’s main button from any field, and plain ↩ doesn’t', async ({ page }) => {
    await openApp(page);
    await runCommand(page, 'Settings');
    const settings = page.getByRole('dialog', { name: 'Settings' });
    const gain = settings.getByRole('checkbox', { name: 'Automatic gain' });
    await gain.focus();
    await page.keyboard.press('Enter');
    await expect(settings).toBeVisible();
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(settings).toBeHidden();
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

  test('Settings opened from ⌘K gives the keyboard back to where it was', async ({ page }) => {
    await openApp(page);
    await putMemos(page, [{ title: 'Groceries', created: '2026-11-17T09:15:00Z', seconds: 4 }]);
    await page.getByRole('option', { name: /Groceries/ }).click();
    await expect(selectedRow(page)).toBeFocused();
    await runCommand(page, 'Settings');
    const settings = page.getByRole('dialog', { name: 'Settings' });
    await expect(settings).toBeVisible();
    await expect(settings.locator(':focus')).toHaveCount(1);
    // whisper runs only in the desktop app, so the browser has no tool paths to set.
    await expect(settings.getByLabel('whisper-cli')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(settings).toBeHidden();
    await expect(selectedRow(page)).toBeFocused();
  });

  test('the Appearance choice in Settings is only as wide as its buttons', async ({ page }) => {
    await openApp(page);
    await runCommand(page, 'Settings');
    const choice = page.getByRole('radiogroup', { name: 'Appearance' });
    await expect(choice).toBeVisible();
    const gap = await choice.evaluate((group) => {
      const buttons = [...group.querySelectorAll('button')].map((b) => b.getBoundingClientRect());
      return group.getBoundingClientRect().right - Math.max(...buttons.map((b) => b.right));
    });
    // The track ends just past the last button (its 2px padding), not at the dialog's edge.
    expect(gap).toBeLessThan(4);
  });

  test('keys typed right after ⌘K reach its field', async ({ page }) => {
    await openApp(page);
    // No wait for the field: a person types straight on, and the first letters must not be lost.
    await page.keyboard.press('ControlOrMeta+KeyK');
    await page.keyboard.type('Settings');
    await expect(commandMenu(page).getByRole('combobox')).toHaveValue('Settings');
  });

  test('the Keyboard Shortcuts window’s section titles stand above their rows', async ({ page }) => {
    await openApp(page);
    await runCommand(page, 'Keyboard Shortcuts');
    const dialog = page.getByRole('dialog', { name: 'Keyboard Shortcuts' });
    await expect(dialog).toBeVisible();
    const look = await dialog.evaluate((d) => {
      const style = (el: Element | null) => getComputedStyle(el!);
      const title = style(d.querySelector('.vx-shortcuts h3'));
      const row = style(d.querySelector('.vx-shortcut dt'));
      return {
        larger: parseFloat(title.fontSize) >= parseFloat(row.fontSize),
        bolder: Number(title.fontWeight) > Number(row.fontWeight),
        sameColor: title.color === row.color,
      };
    });
    expect(look).toEqual({ larger: true, bolder: true, sameColor: true });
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

  test('Press a Shortcut names what a key runs, and Escape or Stop always gives the keys back', async ({
    page,
  }) => {
    const errors = watchErrors(page);
    await openApp(page);
    await page.keyboard.press('ControlOrMeta+Slash');
    const dialog = page.getByRole('dialog', { name: 'Keyboard Shortcuts' });
    const found = dialog.getByRole('status');
    await dialog.getByRole('button', { name: 'Press a Shortcut…' }).click();
    const stop = dialog.getByRole('button', { name: 'Stop' });
    await expect(stop).toBeFocused();
    // ⌘/ would close the window: here it is only looked up.
    await page.keyboard.press('ControlOrMeta+Slash');
    await expect(found).toContainText('runs Keyboard Shortcuts');
    await expect(dialog).toBeVisible();
    // Space on the focused Stop button is looked up too, not a click.
    await page.keyboard.press('Space');
    await expect(found).toContainText('runs Play / Pause');
    await expect(stop).toBeVisible();
    await page.keyboard.press('ControlOrMeta+KeyJ');
    await expect(found).toContainText('runs no command');
    // Escape leaves the mode and keeps the window; the next Escape closes it.
    await page.keyboard.press('Escape');
    await expect(dialog.getByRole('button', { name: 'Press a Shortcut…' })).toBeVisible();
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    // The Stop button leaves it too, and so does closing the window while it listens.
    await page.keyboard.press('ControlOrMeta+Slash');
    await dialog.getByRole('button', { name: 'Press a Shortcut…' }).click();
    await stop.click();
    await page.keyboard.press('ControlOrMeta+Slash');
    await expect(dialog).toBeHidden();
    await page.keyboard.press('ControlOrMeta+Slash');
    await dialog.getByRole('button', { name: 'Press a Shortcut…' }).click();
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();
    await page.keyboard.press('ControlOrMeta+KeyN');
    await expect(page.getByRole('button', { name: 'Stop Recording' })).toBeVisible();
    await page.keyboard.press('ControlOrMeta+KeyN');
    expect(errors).toEqual([]);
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

test.describe('Command menu and shortcuts', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 375, height: 812 } });

  test('on a phone, every Settings control stays inside the dialog', async ({ page }) => {
    await openApp(page);
    await runCommand(page, 'Settings');
    const dialog = page.getByRole('dialog', { name: 'Settings' });
    const edge = (await dialog.boundingBox())!;
    for (const control of await dialog.locator('select, input, .vx-segmented').all()) {
      const box = (await control.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(edge.x + edge.width);
    }
  });
});
