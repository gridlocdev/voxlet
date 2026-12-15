// Desktop checks: a debug build of the app, headless (no window, Dock icon, sound or system dialog) on a throwaway
// profile with generated memos. `just e2e-desktop` builds it first. The throwaway profile and folders matter: a check
// must never read the owner's settings or memos. A headless run never asks macOS for the microphone and gives its page
// a tone instead, and the system audio is a test tone, so nothing real is ever recorded.
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { toneWav } from './audio.ts';
import { FIRST_START, putMemo, savedMemos, test, type DesktopPage } from './desktopPage.ts';
import { expect } from './fixtures.ts';
import { NAS_PORT, ROOT } from './server.ts';

const MAC = process.platform === 'darwin';
const ELECTRON_PROFILE = fileURLToPath(new URL('./fixtures/electron-profile', import.meta.url));

const visible = (folder: string) =>
  readdirSync(folder)
    .filter((f) => f.startsWith('2026'))
    .sort();
const theme = (app: DesktopPage) =>
  app.evaluate(() => ui.all('[role=radio][aria-checked=true]').map(ui.nameOf).join());
const pause = (app: DesktopPage, ms: number) =>
  app.evaluate((time) => new Promise((r) => setTimeout(r, time)), ms);

test.describe('Desktop app', () => {
  test('starts headless, asks for a folder once and lists the memos in it', async ({ desktop }) => {
    const { folder } = desktop;
    let app = desktop.launch({ folder: false });
    await app.open(false);
    expect(await app.profile(), 'the throwaway profile').toBe(desktop.profile);
    expect(await app.window()).toMatchObject({ title: 'Voxlet', visible: false });
    await expect.poll(() => app.hasDialog(FIRST_START)).toBe(true);
    await app.click('Use Documents/Voxlet');
    await app.open();
    expect(await app.hasDialog(FIRST_START)).toBe(false);
    await expect
      .poll(() => app.evaluate(() => document.body.innerText))
      .toContain('No recordings. Press ⌘N to record.');
    // Headless, the microphone is refused without asking macOS, and the app says so.
    await app.press('n', true);
    await expect.poll(() => app.status()).toContain('Voxlet can’t use the microphone.');
    expect(await app.hasButton('Open Privacy Settings')).toBe(true);
    expect(await app.errors()).toEqual([]);
    await app.quit('menu');

    // A memo made elsewhere (another Mac, the NAS) appears; the folder is remembered.
    putMemo(folder, 'Standup notes');
    app = desktop.launch({ folder: false });
    await app.open();
    expect(await app.hasDialog(FIRST_START)).toBe(false);
    expect(await app.status()).toContain('Folder: Voxlet');
    expect(await app.memos()).toEqual(['Standup notes']);
    await app.select('Standup notes');
    await app.press(' ');
    await expect.poll(() => app.hasButton('Pause')).toBe(true);
    expect(await app.errors()).toEqual([]);
    await app.quit('menu');

    // The app stopped while recording (PRD §5.4): the next start offers what was written.
    const spool = path.join(folder, '.voxlet', 'recording');
    mkdirSync(spool, { recursive: true });
    const json = path.join(spool, 'abc.json');
    const part = path.join(spool, 'abc.0000.part');
    writeFileSync(json, JSON.stringify({ startedAt: '2026-11-16T10:15:00.000Z', mime: 'audio/wav' }));
    writeFileSync(part, toneWav(2));
    const hourAgo = new Date(Date.now() - 3_600_000);
    for (const file of [json, part]) utimesSync(file, hourAgo, hourAgo);
    app = desktop.launch({ folder: false });
    await app.open();
    await app.click('Save It', 'A recording didn’t finish');
    await expect.poll(() => app.status()).toContain('Saved “New Recording”.');
    expect((await app.memos()).sort()).toEqual(['New Recording', 'Standup notes']);
    expect(readdirSync(spool)).toEqual([]);
    expect(await app.errors()).toEqual([]);
  });

  test('syncs the memo folder with a NAS server both ways (PRD §12)', async ({ desktop }) => {
    const { folder, temp } = desktop;
    const nas = path.join(temp, 'nas');
    mkdirSync(nas);
    putMemo(folder, 'Here first', { minute: 0 });
    putMemo(nas, 'On the NAS', { minute: 5 });
    const port = NAS_PORT + 1;
    const server = spawn(
      process.execPath,
      ['apps/server/out/main.js', '--dir', nas, '--port', String(port)],
      {
        cwd: ROOT,
        env: { ...process.env, VOXLET_HOST: '127.0.0.1', VOXLET_TOKEN: 'e2e-token' },
        stdio: 'ignore',
      },
    );
    try {
      const app = desktop.launch();
      await app.open();
      await app.press(',', true);
      await app.fill('NAS token', 'e2e-token');
      await app.fill('Sync with NAS', `http://127.0.0.1:${port}`);
      await app.click('Done', 'Settings');
      await expect.poll(() => app.status(), { timeout: 15_000 }).toMatch(/Synced \d\d:\d\d/);
      await expect.poll(() => app.memos()).toContain('On the NAS');
      const both = ['0900 Here first', '0905 On the NAS'];
      const files = both.flatMap((m) => [`2026-11-16 ${m}.json`, `2026-11-16 ${m}.wav`]);
      expect(visible(nas)).toEqual(files);
      expect(visible(folder)).toEqual(files);
      expect(existsSync(path.join(folder, '.voxlet', 'sync.json')), 'the base is kept').toBe(true);

      // ⇧⌘Y syncs now, without waiting for the next round.
      putMemo(nas, 'Later on the NAS', { minute: 10 });
      await app.clickMenu('file.syncNow');
      await expect.poll(() => app.memos()).toContain('Later on the NAS');
      expect(await app.errors()).toEqual([]);
    } finally {
      server.kill();
    }
  });

  test('transcribes a memo in the app with the tools named in Settings (PRD §15)', async ({ desktop }) => {
    const fakes = path.join(ROOT, 'test/fake-whisper');
    const base = putMemo(desktop.folder, 'Errands');
    const app = desktop.launch();
    await app.open();
    await app.press(',', true);
    await app.fill('whisper-cli', path.join(fakes, 'whisper-cli'));
    await app.fill('ffmpeg', path.join(fakes, 'ffmpeg'));
    await app.fill('Whisper model', path.join(fakes, 'ggml-fake.bin'));
    // ⌘↩ presses Done from the field it was typed in, and the field keeps what was typed.
    await app.press('Enter', true);
    await expect.poll(() => app.hasDialog('Settings')).toBe(false);
    await app.select('Errands');
    await app.clickMenu('edit.transcribe');
    const transcript = () =>
      app.evaluate(() => document.querySelector('[aria-label=Transcript]')?.textContent ?? '');
    await expect.poll(transcript, { timeout: 15_000 }).toContain('Café on Friday at noon.');
    expect(visible(desktop.folder)).toEqual([`${base}.json`, `${base}.txt`, `${base}.wav`]);
    expect(await app.errors()).toEqual([]);
  });

  test('records the system audio, a test tone when headless, and a refusal offers Privacy Settings (PRD §5.5)', async ({
    desktop,
  }) => {
    const app = desktop.launch();
    await app.open();
    // Record from, beside the record button, is the same choice as in Settings.
    await app.fill('Record from', 'system');
    await app.press(',', true);
    await expect
      .poll(() =>
        app.evaluate(() => {
          const root = ui.dialog('Settings');
          const choices = root ? (ui.all('select', root) as HTMLSelectElement[]) : [];
          return choices.find((s) => ui.nameOf(s).startsWith('Record from'))?.value;
        }),
      )
      .toBe('system');
    await app.click('Done', 'Settings');

    // No microphone is asked for: only the system audio.
    await app.click('New Recording');
    await app.recorded(5);
    expect(await app.evaluate(() => ui.field('Record from')!.disabled), 'off while recording').toBe(true);
    await app.stopRecording();
    const [memo] = savedMemos(desktop.folder);
    expect(memo!.source).toBe('system');
    const heard = await app.evaluate(
      async (base64) => {
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        const sound = await new OfflineAudioContext(2, 1, 48_000).decodeAudioData(bytes.buffer);
        const pitches = [0, 1].map((channel) => {
          const samples = sound.getChannelData(channel);
          const found: number[] = [];
          for (let start = 24_000; start + 4800 < samples.length - 12_000; start += 4800) {
            let [first, last, count] = [-1, -1, -1];
            for (let i = start + 1; i < start + 4800; i++) {
              const [a, b] = [samples[i - 1]!, samples[i]!];
              if (a >= 0 || b < 0) continue;
              last = i - 1 + a / (a - b);
              if (first < 0) first = last;
              count++;
            }
            found.push(count < 1 ? 0 : (count * 48_000) / (last - first));
          }
          return { low: Math.min(...found), high: Math.max(...found) };
        });
        return { seconds: sound.duration, channels: sound.numberOfChannels, pitches };
      },
      readFileSync(path.join(desktop.folder, memo!.audio)).toString('base64'),
    );
    expect(heard.channels, 'in stereo').toBe(2);
    expect(heard.seconds).toBeGreaterThan(4.6);
    // Steady, so nothing was dropped or repeated: 440 Hz on the left, 660 on the right.
    for (const [i, hz] of [440, 660].entries()) {
      expect(heard.pitches[i]!.low).toBeGreaterThan(hz - 3);
      expect(heard.pitches[i]!.high).toBeLessThan(hz + 3);
    }
    expect(await app.evaluate(() => ui.field('Record from')!.disabled)).toBe(false);

    // Refused, as the system would: the window says so and Open Privacy Settings opens nothing.
    await app.request('refuse-system-audio');
    await app.click('New Recording');
    await expect.poll(() => app.status()).toContain('Voxlet can’t record system audio.');
    await app.click('Open Privacy Settings');
    await expect
      .poll(() => app.log())
      .toMatchObject({
        dialogs: ['System audio: test tone', 'System audio: refused'],
        opened: [expect.stringContaining('Privacy_ScreenCapture')],
      });
    expect(await app.errors()).toEqual([]);
  });

  test('records the microphone and the system audio together', async ({ desktop }) => {
    const app = desktop.launch();
    await app.open();
    await app.fill('Record from', 'both');
    await app.record(3);
    await app.stopRecording();
    expect(savedMemos(desktop.folder)[0]).toMatchObject({ source: 'both' });
    expect((await app.log()).dialogs).toEqual(['Microphone: test tone', 'System audio: test tone']);
    expect(await app.errors()).toEqual([]);
  });

  test('the menu bar runs the page’s commands, and the page gets only its bridge', async ({ desktop }) => {
    const app = desktop.launch();
    await app.open();
    const bar = async () => new Map((await app.menu()).map((m) => [m.menu, m.items]));
    await expect.poll(async () => (await bar()).get('File')).toContain('Open Memo Folder…');
    if (MAC) expect((await bar()).get('Voxlet')).toContain('Settings…');
    await app.clickMenu('app.settings');
    await expect.poll(() => app.hasDialog('Settings')).toBe(true);
    await app.click('Done', 'Settings');

    // Only the page ticks an item. Choosing the ticked one leaves its tick.
    await app.clickMenu('record.from.system');
    await expect.poll(() => app.request('checked', 'record.from.system')).toBe(true);
    await app.clickMenu('record.from.system');
    await pause(app, 300);
    expect(await app.request('checked', 'record.from.system')).toBe(true);
    expect(await app.request('checked', 'record.from.mic')).toBe(false);

    // The page has the bridge's functions and plain values, and may call nothing else of the app or of Tauri.
    const page = await app.evaluate(async () => {
      const g = globalThis as unknown as Record<string, unknown>;
      const leaves: string[] = [];
      const walk = (o: Record<string, unknown>, at: string) => {
        for (const [k, v] of Object.entries(o)) {
          if (v && typeof v === 'object') walk(v as Record<string, unknown>, `${at}${k}.`);
          else leaves.push(`${at}${k}:${typeof v}`);
        }
      };
      walk(g.voxletNative as Record<string, unknown>, '');
      const { invoke } = g.__TAURI_INTERNALS__ as { invoke(name: string, args: object): Promise<unknown> };
      const refused = (name: string, args = {}) =>
        invoke(name, args).then(
          () => false,
          (e: unknown) => /not allowed/.test(String(e)),
        );
      return {
        leaves,
        node: ['require', 'process', 'module', 'ipcRenderer', '__TAURI__'].filter((n) => n in g),
        refused: [
          await refused('plugin:opener|open_url', { url: 'https://example.com' }),
          await refused('plugin:dialog|open'),
          await refused('plugin:event|listen'),
        ],
      };
    });
    expect(page.leaves.filter((l) => !/:(function|string)$/.test(l))).toEqual([]);
    expect(page.leaves).toEqual(expect.arrayContaining(['setMenu:function', 'files.write:function']));
    expect(page.node).toEqual([]);
    expect(page.refused).toEqual([true, true, true]);
    expect(await app.errors()).toEqual([]);
  });

  test('a bug in a headless run ends it with an error, with no crash report on the screen', async ({
    desktop,
  }) => {
    const app = desktop.launch();
    await app.open();
    app.request('panic', 'a deliberate error from the check').catch(() => {});
    expect(await app.exited, 'the app exits with an error code').toBe(1);
    expect(app.stderr).toContain('a deliberate error from the check');
  });

  test('--headless alone: a throwaway profile, muted, and no system dialog, menu or other app', async ({
    desktop,
  }) => {
    const app = desktop.launch({ own: false, args: ['--headless'] });
    await app.open(false);
    const profile = await app.profile();
    expect(path.dirname(profile), 'in the temporary folder').toBe(desktop.temp);
    expect(path.basename(profile)).toMatch(/^voxlet-headless-/);
    expect(await app.window()).toMatchObject({ visible: false });

    // Open Memo Folder answers from the test, without the system's folder dialog.
    const picked = path.join(desktop.temp, 'Picked');
    mkdirSync(picked);
    await app.request('choose-folder', picked);
    await app.click('Choose Folder…');
    await app.open();
    expect(await app.status()).toContain('Folder: Picked');
    const other = path.join(desktop.temp, 'Other');
    mkdirSync(other);
    await app.request('choose-folder', other);
    await app.press('o', true);
    await expect.poll(() => app.status()).toContain('Folder: Other');

    // The microphone is refused without asking macOS, and Open Privacy Settings opens nothing.
    await app.press('n', true);
    await app.click('Open Privacy Settings');
    await expect
      .poll(() => app.log())
      .toMatchObject({
        dialogs: ['Open Memo Folder', 'Open Memo Folder', 'Microphone: refused without asking'],
        opened: [expect.stringContaining('x-apple.systempreferences:')],
        shows: 1,
      });
    expect(await app.errors()).toEqual([]);

    // One that was killed leaves its profile for the next run to sweep; one that ends takes it along.
    app.process.kill('SIGKILL');
    await app.exited;
    expect(existsSync(profile)).toBe(true);
    const next = desktop.launch({ own: false, args: ['--headless'] });
    await next.open(false);
    expect(existsSync(profile), 'the last run’s profile is swept').toBe(false);
    const nextProfile = await next.profile();
    await next.quit('menu');
    expect(existsSync(nextProfile)).toBe(false);
  });

  test('keeps a setting changed just before the window closes or the app quits', async ({ desktop }) => {
    test.setTimeout(240_000);
    const ways = ['close', 'menu', ...(MAC ? (['terminate'] as const) : [])] as const;
    let app = desktop.launch();
    await app.open();
    const choices = ['Light', 'Dark'];
    for (const how of ways)
      for (let i = 0; i < 10; i++) {
        await app.clickMenu('app.settings');
        await expect.poll(() => app.hasDialog('Settings')).toBe(true);
        const choice = choices[i % 2]!;
        const ending = await app.evaluate((c) => {
          ui.button(c, 'Settings')!.click();
          return true;
        }, choice);
        expect(ending).toBe(true);
        if (how === 'close' && MAC) {
          await app.request('close');
          await expect.poll(() => app.request('open'), { intervals: [20], timeout: 10_000 }).toBe(false);
          // The app ends as hard as it can once the window is gone.
          app.process.kill('SIGKILL');
          await app.exited;
        } else {
          await app.quit(how);
          expect(await app.exited).toBe(0);
        }
        app = desktop.launch();
        await app.open();
        await app.clickMenu('app.settings');
        await expect.poll(() => theme(app), `${how}, try ${i + 1}`).toBe(choice);
        await app.click('Done', 'Settings');
      }
  });

  test('goes on without its window on a Mac, and opens it again', async ({ desktop }) => {
    test.skip(!MAC, 'Elsewhere the app ends with its window.');
    putMemo(desktop.folder, 'Still here');
    const app = desktop.launch();
    await app.open();
    await app.request('close');
    await expect.poll(() => app.request('open'), { timeout: 10_000 }).toBe(false);
    await settle();
    expect(app.process.exitCode).toBeNull();
    await app.request('reopen');
    await expect.poll(() => app.request('open')).toBe(true);
    await app.openAgain();
    expect(await app.memos()).toEqual(['Still here']);
    // It still saves and quits as the first window did.
    await app.record(1);
    await app.quit('menu');
    expect(await app.exited).toBe(0);
    expect(savedMemos(desktop.folder)).toHaveLength(2);
  });

  test('closes even when the page never answers', async ({ desktop }) => {
    test.setTimeout(45_000);
    const app = desktop.launch();
    await app.open();
    app.request('eval', 'for (;;);').catch(() => {});
    const start = Date.now();
    await app.quit('menu');
    expect(await app.exited).toBe(0);
    expect(Date.now() - start).toBeGreaterThan(14_000);
  });

  test('the page comes back when its process ends', async ({ desktop }) => {
    test.skip(!MAC, 'Only the system web view on a Mac says so.');
    putMemo(desktop.folder, 'Still here');
    const app = desktop.launch();
    await app.open();
    await app.request('crash');
    await app.openAgain();
    expect(await app.memos()).toEqual(['Still here']);
    await app.quit('menu');
    expect(await app.exited).toBe(0);
  });

  test('takes over the settings of the Electron version, once', async ({ desktop }) => {
    cpSync(ELECTRON_PROFILE, desktop.profile, { recursive: true });
    let app = desktop.launch();
    await app.open();
    const kept = () => app.evaluate(() => localStorage.getItem('voxlet.settings'));
    const settings = JSON.parse((await kept())!) as Record<string, unknown>;
    expect(settings).toMatchObject({
      theme: 'dark',
      inputLabel: 'Desk Mïc 🎙',
      inputDevice: 'Desk Mïc 🎙',
    });
    await app.clickMenu('app.settings');
    await expect.poll(() => theme(app)).toBe('Dark');
    await app.click('Light', 'Settings');
    await app.quit('menu');
    app = desktop.launch();
    await app.open();
    expect(JSON.parse((await kept())!)).toMatchObject({ theme: 'light' });
  });

  test('⌘Z in a text field takes back typing, and nothing else', async ({ desktop }) => {
    test.skip(!MAC, 'The check can only press keys as the system does on a Mac.');
    const app = desktop.launch();
    await app.open();
    await app.evaluate(() => ui.field('Search')!.focus());
    await app.type('notes');
    expect(await app.fieldValue('Search')).toBe('notes');
    const z = '6,z';
    await app.request('key', z);
    await expect.poll(() => app.fieldValue('Search')).toBe('');
    await app.evaluate(() => {
      const keys = { key: 'z', metaKey: true, shiftKey: true, bubbles: true, cancelable: true };
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', keys));
    });
    await expect.poll(() => app.fieldValue('Search')).toBe('notes');
  });

  test('opens a link outside, and only web and mail links', async ({ desktop }) => {
    test.skip(!MAC, 'The check can only click with the mouse on a Mac.');
    const app = desktop.launch();
    await app.open();
    // The app has no links of its own today, so this puts some on the page. A script's click can't open one.
    for (const href of ['https://example.com/', 'file:///etc/hosts', 'mailto:someone@example.com']) {
      await app.evaluate((to) => {
        document.querySelector('#check-link')?.remove();
        const link = Object.assign(document.createElement('a'), {
          id: 'check-link',
          href: to,
          target: '_blank',
        });
        Object.assign(link.style, {
          position: 'fixed',
          left: '300px',
          top: '300px',
          width: '80px',
          height: '40px',
          zIndex: '99',
        });
        link.textContent = 'Link';
        document.body.append(link);
      }, href);
      await pause(app, 100);
      await app.request('mouse', '320,315');
      await pause(app, 300);
    }
    expect((await app.log()).opened).toEqual(['https://example.com/', 'mailto:someone@example.com']);
    expect(await app.evaluate(() => location.href)).toMatch(/^tauri:/);
  });

  test('the toolbar stands in for the title bar on macOS', async ({ desktop }) => {
    test.skip(!MAC, 'Other systems keep their title bar.');
    const app = desktop.launch();
    await app.open();
    const place = (selector: string) =>
      app.evaluate((s) => {
        const { x, y, width, height } = document.querySelector(s)!.getBoundingClientRect();
        return { x: x + width / 2, y: y + height / 2, left: x };
      }, selector);
    const toolbar = await place('.vx-toolbar');
    const offCentre = async () => Math.abs((await app.window()).lights! - toolbar.y);
    expect(await offCentre(), 'the traffic lights are in the middle of it').toBeLessThanOrEqual(1);
    expect((await place('.vx-toolbar button')).left, 'room for them').toBeGreaterThan(75);
    // Real mouse events: the toolbar drags the window, and a button in it doesn't.
    await app.request('mouse', `${toolbar.x},${toolbar.y}`);
    await expect.poll(async () => (await app.log()).titleBar).toEqual(['drag']);
    const button = await place('.vx-toolbar [aria-label=Settings]');
    await app.request('mouse', `${button.x},${button.y}`);
    await expect.poll(() => app.hasDialog('Settings')).toBe(true);
    expect((await app.log()).titleBar).toEqual(['drag']);
    // The dialog's shade covers the toolbar now, which still drags the window.
    await app.request('mouse', `${toolbar.x},${toolbar.y}`);
    await expect.poll(async () => (await app.log()).titleBar).toEqual(['drag', 'drag']);
    expect(await app.hasDialog('Settings')).toBe(true);
  });
});

/** Longer than the app may take to end by itself. */
const settle = () => new Promise((r) => setTimeout(r, 1500));
