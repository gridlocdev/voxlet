// Recording and playing in the desktop app (PRD §5, §6): that what was recorded is whole and never lost, however the
// app ends. The microphone is a tone made in the page whose pitch climbs, so a recording tells when each moment of it
// was made. A headless run never opens a real one: the app refuses it, the web view refuses it, and the page has none.
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listen, putMemo, savedMemos, test, type Desktop, type DesktopPage } from './desktopPage.ts';
import { expect } from './fixtures.ts';

const MAC = process.platform === 'darwin';
const FORMATS = fileURLToPath(new URL('./fixtures/formats', import.meta.url));
const UNFINISHED = 'A recording didn’t finish';

const spool = (folder: string) => path.join(folder, '.voxlet', 'recording');
const spooled = (folder: string) => (existsSync(spool(folder)) ? readdirSync(spool(folder)) : []);

/** The folder's one memo, with its audio checked: whole, in step and without a silent moment. */
async function wholeMemo(app: DesktopPage, folder: string, seconds: number) {
  const memos = savedMemos(folder);
  expect(memos).toHaveLength(1);
  const heard = await listen(app, path.join(folder, memos[0]!.audio));
  const atStop = await app.evaluate(() => voxletQuiet.atStop ?? null);
  const about = `all of it: heard ${heard.from.toFixed(2)} to ${heard.to.toFixed(2)} s, at the stop ${JSON.stringify(atStop)}`;
  expect(heard.seconds, about).toBeGreaterThan(seconds - 0.3);
  expect(heard.drift, 'no gap and no skip').toBeLessThan(0.06);
  expect(heard.silent).toBe(0);
  expect(Math.abs(memos[0]!.durationMs / 1000 - heard.seconds)).toBeLessThan(0.3);
  return { ...memos[0]!, heard };
}

/** Waits until the recording has `seconds` in the spool, which the page writes to every second. */
async function recordIntoSpool(app: DesktopPage, desktop: Desktop, seconds: number): Promise<void> {
  await app.record(seconds);
  await expect
    .poll(() => spooled(desktop.folder).filter((f) => f.endsWith('.part')).length)
    .toBeGreaterThan(0);
}

test.describe('Recording', () => {
  test('records Opus in WebM while the window is hidden, whole and in step', async ({ desktop }) => {
    test.setTimeout(60_000);
    const app = desktop.launch();
    await app.open();
    await app.record(20);
    await app.stopRecording();
    const memo = await wholeMemo(app, desktop.folder, 20);
    expect(memo).toMatchObject({ title: 'New Recording', mime: 'audio/webm;codecs=opus', source: 'mic' });
    expect(memo.audio).toMatch(/^\d{4}-\d\d-\d\d \d{4} New Recording\.webm$/);
    expect(memo.peaks.length).toBeGreaterThan(100);
    expect(spooled(desktop.folder)).toEqual([]);
    expect(await app.errors()).toEqual([]);
  });

  test('loses nothing while the computer is busy', async ({ desktop }) => {
    test.setTimeout(60_000);
    const app = desktop.launch();
    await app.open();
    const busy = Array.from({ length: 12 }, () =>
      spawn(process.execPath, ['-e', 'const end = Date.now() + 20_000; while (Date.now() < end);']),
    );
    try {
      await app.record(12);
      await app.stopRecording();
    } finally {
      for (const p of busy) p.kill('SIGKILL');
    }
    await wholeMemo(app, desktop.folder, 12);
  });

  test('a pause leaves no hole', async ({ desktop }) => {
    const app = desktop.launch();
    await app.open();
    await app.record(2);
    await app.click('Pause Recording');
    await app.evaluate(() => new Promise((r) => setTimeout(r, 1500)));
    await app.click('Resume Recording');
    await app.recorded(4);
    await app.stopRecording();
    const [memo] = savedMemos(desktop.folder);
    const heard = await listen(app, path.join(desktop.folder, memo!.audio));
    expect(heard.silent).toBe(0);
    expect(heard.seconds).toBeGreaterThan(3.7);
    expect(heard.seconds).toBeLessThan(5);
    // The pitch jumps by the pause's length, once.
    expect(heard.drift).toBeGreaterThan(1.3);
  });

  for (const how of ['close', 'menu', ...(MAC ? (['terminate'] as const) : [])] as const)
    test(`saves the recording before it goes (${how})`, async ({ desktop }) => {
      let app = desktop.launch();
      await app.open();
      await app.record(3);
      if (how === 'close' && MAC) {
        // A Mac app goes on without its window.
        await app.request('close');
        await expect.poll(() => app.request('open'), { timeout: 10_000 }).toBe(false);
        expect(savedMemos(desktop.folder)).toHaveLength(1);
        await app.request('terminate').catch(() => undefined);
        expect(await app.exited).toBe(0);
      } else {
        await app.quit(how);
        expect(await app.exited).toBe(0);
      }
      expect(spooled(desktop.folder)).toEqual([]);
      app = desktop.launch();
      await app.open();
      expect(await app.memos()).toEqual(['New Recording']);
      await wholeMemo(app, desktop.folder, 3);
    });

  test('offers to save a recording cut off when the app was killed, seconds after it starts again', async ({
    desktop,
  }) => {
    test.setTimeout(60_000);
    let app = desktop.launch();
    await app.open();
    await recordIntoSpool(app, desktop, 5);
    app.process.kill('SIGKILL');
    await app.exited;
    expect(savedMemos(desktop.folder)).toEqual([]);

    app = desktop.launch();
    await app.open();
    // It was written to a moment ago, so at first it may be another window's.
    await expect.poll(() => app.hasDialog(UNFINISHED), { timeout: 20_000 }).toBe(true);
    await app.click('Save It', UNFINISHED);
    await expect.poll(() => app.status()).toContain('Saved “New Recording”.');
    // The last second may be missing (PRD §5.4).
    await wholeMemo(app, desktop.folder, 4);
    expect(spooled(desktop.folder)).toEqual([]);
  });

  test('offers to save a recording cut off when the page’s process ended', async ({ desktop }) => {
    test.skip(!MAC, 'Only the system web view on a Mac says that its process ended.');
    test.setTimeout(60_000);
    const app = desktop.launch();
    await app.open();
    await recordIntoSpool(app, desktop, 5);
    await app.request('crash');
    await app.openAgain();
    await expect.poll(() => app.hasDialog(UNFINISHED), { timeout: 20_000 }).toBe(true);
    await app.click('Save It', UNFINISHED);
    await expect.poll(() => app.status()).toContain('Saved “New Recording”.');
    await wholeMemo(app, desktop.folder, 4);
    expect(spooled(desktop.folder)).toEqual([]);
  });

  for (const how of ['menu', 'terminate'] as const)
    test(`stays open while a recording can’t be saved (${how})`, async ({ desktop }) => {
      test.skip(!MAC, 'Folders are made read-only here.');
      const app = desktop.launch();
      await app.open();
      await recordIntoSpool(app, desktop, 3);
      chmodSync(desktop.folder, 0o500);
      if (how === 'menu') await app.clickMenu('app:quit');
      else await app.request('terminate');
      await expect
        .poll(() => app.status())
        .toContain('A recording couldn’t be saved. Close again to throw away');
      // Nothing closes it later, either.
      await app.evaluate(() => new Promise((r) => setTimeout(r, 2000)));
      expect(await app.request('open')).toBe(true);
      expect(spooled(desktop.folder).length, 'the spool still has it').toBeGreaterThan(0);
      chmodSync(desktop.folder, 0o700);
      await app.click('Try Again');
      await expect.poll(() => app.status()).toContain('Saved “New Recording”.');
      await wholeMemo(app, desktop.folder, 3);
      await app.quit(how);
      expect(await app.exited).toBe(0);
    });

  test('Try Again saves what a full or locked disk refused', async ({ desktop }) => {
    test.skip(!MAC, 'Folders are made read-only here.');
    const app = desktop.launch();
    await app.open();
    await recordIntoSpool(app, desktop, 3);
    chmodSync(desktop.folder, 0o500);
    await app.click('Stop Recording');
    await expect.poll(() => app.status()).toContain('The recording couldn’t be saved');
    chmodSync(desktop.folder, 0o700);
    await app.click('Try Again');
    await expect.poll(() => app.status()).toContain('Saved “New Recording”.');
    await wholeMemo(app, desktop.folder, 3);
    expect(spooled(desktop.folder)).toEqual([]);
  });

  test('stops and saves when the computer goes to sleep', async ({ desktop }) => {
    test.skip(!MAC, 'The check can only say so on a Mac.');
    const app = desktop.launch();
    await app.open();
    await app.record(3);
    await app.request('sleep');
    await expect.poll(() => app.status()).toContain('Recording stopped: the computer went to sleep.');
    await wholeMemo(app, desktop.folder, 3);
  });

  test('records from the microphone chosen by name, and says when it isn’t connected', async ({
    desktop,
  }) => {
    const app = desktop.launch();
    await app.open();
    await app.request('microphones', 'Tone Microphone\nSecond Microphone');
    await app.clickMenu('app.settings');
    await expect
      .poll(() => app.evaluate(() => [...(ui.field('Microphone')?.options ?? [])].map((o) => o.label)))
      .toEqual(['System default', 'Tone Microphone', 'Second Microphone']);
    await app.fill('Microphone', 'Second Microphone');
    await app.click('Done', 'Settings');
    await app.record(1);
    const asked = () =>
      app.evaluate(() => (voxletQuiet.asked.at(-1)!.audio as MediaTrackConstraints).deviceId ?? null);
    expect(await asked()).toEqual({ exact: 'tone-2' });
    await app.stopRecording();

    await app.request('microphones', 'Tone Microphone');
    await app.evaluate(() => {
      const list = navigator.mediaDevices.enumerateDevices.bind(navigator.mediaDevices);
      navigator.mediaDevices.enumerateDevices = async () =>
        (await list()).filter((d) => d.label !== 'Second Microphone');
    });
    await app.click('New Recording');
    await expect
      .poll(() => app.status())
      .toContain('Using the default microphone; Second Microphone isn’t connected.');
    expect(await asked()).toBeNull();
    await app.recorded(1);
    await app.stopRecording();
  });
});

test.describe('Playback', () => {
  test('plays every kind of file, at every speed, and draws its waveform', async ({ desktop }) => {
    test.setTimeout(90_000);
    const files = readdirSync(FORMATS).sort();
    for (const [i, file] of files.entries()) {
      const ext = path.extname(file).slice(1);
      const audio = { ext, bytes: readFileSync(path.join(FORMATS, file)) };
      putMemo(desktop.folder, file.replace('.', ' '), { minute: i + 1, seconds: 3, audio });
    }
    putMemo(desktop.folder, 'tone wav', { minute: 30, seconds: 20 });
    const app = desktop.launch();
    await app.open();
    const titles = [...files.map((f) => f.replace('.', ' ')), 'tone wav'];
    await expect.poll(async () => (await app.memos()).length).toBe(titles.length);
    const position = () => app.evaluate(() => Number(ui.field('Position')?.value ?? 0));
    for (const title of titles) {
      await app.select(title);
      await expect
        .poll(() => app.evaluate(() => document.querySelector('.vx-player-title')?.textContent))
        .toBe(title);
      await app.click('Play');
      await expect.poll(position, { message: `${title} plays` }).toBeGreaterThan(300);
      await app.click('Pause');
      expect(await app.evaluate(() => document.querySelector('[role=alert]')?.textContent ?? ''), title).toBe(
        '',
      );
    }
    for (const speed of await app.evaluate(() => [...ui.field('Speed')!.options].map((o) => o.value))) {
      await app.fill('Speed', speed);
      await app.evaluate(() => {
        const field = ui.field('Position')!;
        field.value = '0';
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await app.click('Play');
      const measured = await app.evaluate(async () => {
        const audio = voxletQuiet.played.at(-1)!;
        const now = () => [performance.now(), audio.currentTime * 1000] as const;
        // The sound card starts first, and the player's clock follows it from then on.
        while (now()[1] < 700) await new Promise((r) => setTimeout(r, 5));
        const [t0, p0] = now();
        await new Promise((r) => setTimeout(r, 900));
        const [t1, p1] = now();
        return (p1 - p0) / (t1 - t0);
      });
      expect(Math.abs(measured / Number(speed) - 1), `speed ${speed}: ${measured}`).toBeLessThan(0.2);
      if (await app.hasButton('Pause')) await app.click('Pause');
    }
    expect(await app.errors()).toEqual([]);
  });

  test('trims a memo an earlier version recorded', async ({ desktop }) => {
    putMemo(desktop.folder, 'Old one', {
      seconds: 6.177,
      audio: { ext: 'webm', bytes: readFileSync(path.join(FORMATS, 'chromium.webm')) },
    });
    const app = desktop.launch();
    await app.open();
    await app.select('Old one');
    await app.clickMenu('edit.trim');
    await expect.poll(() => app.hasButton('Trim')).toBe(true);
    await app.fill('Start', '2000');
    await app.click('Trim');
    await expect.poll(() => savedMemos(desktop.folder)[0]?.durationMs).toBeLessThan(4500);
    const [memo] = savedMemos(desktop.folder);
    const heard = await listen(app, path.join(desktop.folder, memo!.audio));
    expect(heard.seconds).toBeGreaterThan(3.9);
    expect(heard.seconds).toBeLessThan(4.5);
    expect(heard.drift).toBeLessThan(0.06);
  });
});
