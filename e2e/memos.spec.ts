// Recording, the memo list and playback in the browser build (PRD §5, §6), on a fake microphone that plays a
// generated tone and on generated fixture memos. The real microphone is never used.
import {
  expect,
  openApp,
  privateNames,
  privateText,
  putMemos,
  selectedRow,
  test,
  watchErrors,
} from './fixtures.ts';

const MEMOS = [
  { title: 'Groceries', created: '2026-11-17T09:15:00Z', seconds: 4 },
  { title: 'Call back the plumber', created: '2026-11-16T18:40:00Z', seconds: 20 },
  { title: 'Song idea', created: '2026-11-02T21:05:00Z', seconds: 3 },
];

test.describe('Recording', () => {
  test('⌘N records from the microphone and ⌘N again saves the memo', async ({ page }) => {
    const errors = watchErrors(page);
    await openApp(page);
    await expect(page.getByText('No recordings. Press ⌘N to record.')).toBeVisible();
    await page.keyboard.press('ControlOrMeta+KeyN');
    await expect(page.getByRole('button', { name: 'Stop Recording' })).toBeVisible();
    await expect(page.getByRole('timer', { name: 'Recording time' })).toHaveText('0:02', { timeout: 5000 });
    // The row at the top draws the microphone's level as it records (§5.1).
    const live = page.getByRole('main').locator('[aria-hidden=true]', { hasText: 'New Recording' });
    await expect(live).toContainText('Recording');
    await expect(live.locator('svg rect')).not.toHaveCount(0);
    await page.keyboard.press('ControlOrMeta+KeyN');
    await expect(page.getByRole('contentinfo')).toContainText('Saved “New Recording”.');
    await expect(live).toHaveCount(0);
    const row = page.getByRole('option', { name: /New Recording/ });
    await expect(row).toHaveAttribute('aria-selected', 'true');

    // `.voxlet` holds the app's own files (the recording's crash spool, the trash).
    const names = (await privateNames(page)).filter((n) => n !== '.voxlet');
    expect(names).toHaveLength(2);
    expect(names[0]).toMatch(/^\d{4}-\d\d-\d\d \d{4} New Recording\.json$/);
    expect(names[1]).toMatch(/^\d{4}-\d\d-\d\d \d{4} New Recording\.webm$/);
    const meta = JSON.parse(await privateText(page, names[0]!)) as Record<string, unknown>;
    expect(meta).toMatchObject({ voxlet: 1, title: 'New Recording', mime: 'audio/webm;codecs=opus' });
    expect(meta.durationMs).toBeGreaterThan(1500);
    expect(String(meta.peaks).length, 'the waveform was drawn from the recording').toBeGreaterThan(100);
    expect(errors).toEqual([]);
  });

  test('pauses and resumes, and the toolbar button stops it', async ({ page }) => {
    await openApp(page);
    await page.getByRole('button', { name: 'New Recording' }).click();
    await expect(page.getByRole('timer', { name: 'Recording time' })).toHaveText('0:01', { timeout: 5000 });
    await page.keyboard.press('ControlOrMeta+Shift+KeyP');
    await expect(page.getByRole('button', { name: 'Resume Recording' })).toBeVisible();
    await page.keyboard.press('ControlOrMeta+Shift+KeyP');
    await expect(page.getByRole('button', { name: 'Pause Recording' })).toBeVisible();
    await page.getByRole('button', { name: 'Stop Recording' }).click();
    await expect(page.getByRole('option', { name: /New Recording/ })).toBeVisible();
  });

  test('a recording under half a second is dropped', async ({ page }) => {
    await openApp(page);
    await page.keyboard.press('ControlOrMeta+KeyN');
    await expect(page.getByRole('button', { name: 'Stop Recording' })).toBeVisible();
    await page.keyboard.press('ControlOrMeta+KeyN');
    await expect(page.getByRole('contentinfo')).toContainText('Recording too short.');
    expect(await privateNames(page)).toEqual([]);
  });
});

test.describe('The memo list', () => {
  test('lists memos newest first with their dates and lengths', async ({ page }) => {
    await openApp(page);
    await putMemos(page, MEMOS);
    const rows = page.getByRole('option');
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toContainText('Groceries');
    await expect(rows.nth(0)).toContainText('0:04');
    await expect(rows.nth(1)).toContainText('Call back the plumber');
    await expect(rows.nth(1)).toContainText('Yesterday');
    await expect(rows.nth(2)).toContainText('Song idea');
    await expect(page.getByRole('contentinfo')).toContainText('3 memos');
  });

  test('↓ and ↑ move the selection and show it in the player', async ({ page }) => {
    await openApp(page);
    await putMemos(page, MEMOS);
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('option', { name: /Groceries/ })).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('option', { name: /plumber/ })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('region', { name: 'Player' }).getByRole('heading')).toHaveText(
      'Call back the plumber',
    );
    await page.keyboard.press('ArrowUp');
    await expect(page.getByRole('region', { name: 'Player' }).getByRole('heading')).toHaveText('Groceries');
  });

  test('↓ keeps the selected memo in view in a long list', async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 360 });
    await openApp(page);
    const many = Array.from({ length: 30 }, (_, i) => ({
      title: `Memo ${String(i + 1).padStart(2, '0')}`,
      created: new Date(Date.UTC(2026, 10, 17, 9, 59 - i)).toISOString(),
      seconds: 0.2,
    }));
    await putMemos(page, many);
    await expect(page.getByRole('option')).toHaveCount(30);
    for (let i = 0; i < 25; i++) await page.keyboard.press('ArrowDown');
    const row = page.locator('[role=option][aria-selected=true]');
    await expect(row).toContainText('Memo 25');
    await expect(row).toBeInViewport();
  });

  test('a click selects a memo', async ({ page }) => {
    await openApp(page);
    await putMemos(page, MEMOS);
    await page.getByText('Song idea').click();
    await expect(page.getByRole('region', { name: 'Player' }).getByRole('heading')).toHaveText('Song idea');
  });
});

test.describe('Playback', () => {
  test('Space plays and pauses; ← and → skip 15 seconds', async ({ page }) => {
    const errors = watchErrors(page);
    await openApp(page);
    await putMemos(page, MEMOS);
    await page.getByText('Call back the plumber').click();
    const position = page.getByRole('slider', { name: 'Position' });
    await expect(position).toBeEnabled();
    await page.keyboard.press('Space');
    await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
    await page.keyboard.press('ArrowRight');
    await expect(position).toHaveAttribute('aria-valuetext', /^0:1[5-9] of 0:20$/);
    await page.keyboard.press('Space');
    await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
    await page.keyboard.press('ArrowLeft');
    await expect(position).toHaveAttribute('aria-valuetext', /^0:0[0-4] of 0:20$/);
    expect(errors).toEqual([]);
  });

  test('[ and ] change the speed, and it is kept', async ({ page }) => {
    await openApp(page);
    await putMemos(page, MEMOS);
    await page.getByText('Groceries').click();
    const speed = page.getByRole('combobox', { name: 'Speed' });
    await selectedRow(page).focus();
    await page.keyboard.press('BracketRight');
    await expect(speed).toHaveValue('1.25');
    await page.reload();
    await page.getByText('Groceries').click();
    await expect(page.getByRole('combobox', { name: 'Speed' })).toHaveValue('1.25');
    await selectedRow(page).focus();
    await page.keyboard.press('BracketLeft');
    await expect(page.getByRole('combobox', { name: 'Speed' })).toHaveValue('1');
  });

  test('a click on the waveform jumps to that point', async ({ page }) => {
    await openApp(page);
    await putMemos(page, MEMOS);
    await page.getByText('Call back the plumber').click();
    const position = page.getByRole('slider', { name: 'Position' });
    await expect(position).toBeEnabled();
    const box = (await position.boundingBox())!;
    await page.mouse.click(box.x + box.width * 0.75, box.y + box.height / 2);
    await expect(position).toHaveAttribute('aria-valuetext', /^0:1[4-6] of 0:20$/);
    await expect(
      page.getByRole('button', { name: 'Play', exact: true }),
      'a jump does not start playing',
    ).toBeVisible();
  });

  test('⇧⌘K turns on Skip Silence, which jumps over a long quiet stretch', async ({ page }) => {
    const errors = watchErrors(page);
    await openApp(page);
    await putMemos(page, [
      { title: 'Long pause', created: '2026-11-17T09:15:00Z', seconds: 20, quiet: [1, 18] },
    ]);
    await page.getByText('Long pause').click();
    const toggle = page.getByRole('button', { name: 'Skip Silence' });
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await selectedRow(page).focus();
    await page.keyboard.press('ControlOrMeta+Shift+KeyK');
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Space');
    const position = page.getByRole('slider', { name: 'Position' });
    await expect(position).toHaveAttribute('aria-valuetext', /^0:1[7-9] of 0:20$/, { timeout: 6000 });
    expect(errors).toEqual([]);
  });

  test('a recording plays back', async ({ page }) => {
    await openApp(page);
    await page.keyboard.press('ControlOrMeta+KeyN');
    await expect(page.getByRole('timer', { name: 'Recording time' })).toHaveText('0:02', { timeout: 5000 });
    await page.keyboard.press('ControlOrMeta+KeyN');
    await expect(page.getByRole('contentinfo')).toContainText('Saved');
    await selectedRow(page).focus();
    await page.keyboard.press('Space');
    await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Player' }).getByRole('alert')).toHaveCount(0);
  });
});
