// What the desktop checks see and do on the page of the app they drive (desktopApp.ts): its memos, buttons and dialogs,
// by the role and name a user knows them by. A click here is an event sent to the element; the checks of the window
// itself send the app real mouse events. Every run has a profile and folders of its own.
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { memoJson, toneWav } from './audio.ts';
import { DesktopApp } from './desktopApp.ts';
import { expect, test as base } from './fixtures.ts';

/** In the page: how its elements are found. Installed by `lookAround`, as the global `ui`. */
interface Ui {
  all(selector: string, root?: ParentNode): HTMLElement[];
  nameOf(el: Element): string;
  dialog(name: string): HTMLElement | undefined;
  /** The button, menu item or tab called `name`, in the dialog called `dialog` if given. */
  button(name: string, dialog?: string): HTMLElement | undefined;
  field(label: string): (HTMLInputElement & HTMLSelectElement) | undefined;
  memo(title: string): HTMLElement | undefined;
}

declare global {
  const ui: Ui;
  /** What e2e/quiet.js put in the page instead of a microphone. */
  const voxletQuiet: {
    /** When the last recording was told to stop: the seconds of tone made, and the seconds passed. */
    atStop?: { readonly tone: number; readonly clock: number } | null;
    readonly opened: {
      readonly track: MediaStreamTrack;
      readonly context: AudioContext;
      readonly from: number;
    }[];
    readonly asked: MediaStreamConstraints[];
    /** Every player used, the latest last. */
    readonly played: HTMLMediaElement[];
    readonly SLIDE: number;
  };
}

function lookAround(): void {
  const all: Ui['all'] = (selector, root = document) => [...root.querySelectorAll<HTMLElement>(selector)];
  const nameOf = (el: Element) => {
    const by = el.getAttribute('aria-labelledby');
    const named = by ? document.getElementById(by) : (el as HTMLInputElement).labels?.[0];
    return (el.getAttribute('aria-label') ?? (named ?? el).textContent ?? '').trim();
  };
  const called = (want: string) => (el: Element) => nameOf(el) === want;
  const dialog = (name: string) => all('[role=dialog]').find(called(name));
  const it: Ui = {
    all,
    nameOf,
    dialog,
    button: (name, within) => {
      const root = within ? dialog(within) : document;
      return root && all('button, [role=menuitem], [role=radio]', root).find(called(name));
    },
    // A label around a menu holds the menu's choices too.
    field: (label) =>
      all('input, select, textarea').find((el) => nameOf(el).startsWith(label)) as ReturnType<Ui['field']>,
    memo: (title) => all('[role=option]').find((el) => el.textContent?.includes(title)),
  };
  Object.assign(globalThis, { ui: it });
}

export const FIRST_START = 'Where should Voxlet keep memos?';

export class DesktopPage extends DesktopApp {
  /** Waits for the page to draw, and to list its folder's memos unless it has none yet. */
  async open(listed = true): Promise<void> {
    await this.evaluate(lookAround);
    await expect.poll(() => this.evaluate(() => document.querySelector('.vx-status') !== null)).toBe(true);
    if (listed) await expect.poll(() => this.status(), { timeout: 15_000 }).toMatch(/Folder: /);
  }
  /**
   * The page loaded again, after its process ended or in a new window. The web view drops the answer to a script it is
   * sent before the page has loaded, so a question left unanswered is asked again.
   */
  async openAgain(): Promise<void> {
    const loaded = () =>
      Promise.race([
        this.request('eval', 'typeof ui === "undefined" && document.readyState === "complete"').catch(
          () => false,
        ),
        new Promise((resolve) => setTimeout(resolve, 1000, false)),
      ]);
    await expect.poll(loaded, { timeout: 15_000 }).toBe(true);
    await this.open();
  }

  status = () => this.evaluate(() => document.querySelector('footer')?.textContent ?? '');
  /** The titles in the memo list. */
  memos = () =>
    this.evaluate(() =>
      ui
        .all('[role=listbox][aria-label=Recordings] [role=option]')
        .map((o) => o.querySelector('.vx-memo-title')?.textContent ?? o.textContent ?? ''),
    );
  select = (title: string) => this.act((t) => ui.memo(t), title, 'memo');
  hasDialog = (name: string) => this.evaluate((n) => ui.dialog(n) !== undefined, name);
  hasButton = (name: string) => this.evaluate((n) => ui.button(n) !== undefined, name);
  /** Waits for the button and clicks it. */
  async click(name: string, dialog?: string): Promise<void> {
    await this.act((w) => ui.button(w.name, w.dialog), { name, dialog }, 'button');
  }
  private async act<A>(find: (arg: A) => HTMLElement | undefined, arg: A, what: string): Promise<void> {
    const asked = `const el = (${find.toString()})(${JSON.stringify(arg)}); if (!el || el.disabled) return false; el.click(); return true;`;
    await expect
      .poll(() => this.request('eval', `(() => { ${asked} })()`), {
        message: `${what} ${JSON.stringify(arg)}`,
      })
      .toBe(true);
  }

  fieldValue = (label: string) => this.evaluate((l) => ui.field(l)?.value ?? null, label);
  /** Gives a field a new value, as typing it or choosing it and then leaving it does. A hidden page has no focus to lose. */
  async fill(label: string, value: string): Promise<void> {
    await expect.poll(() => this.fieldValue(label), `field ${label}`).not.toBeNull();
    await this.evaluate(
      async (f) => {
        const field = ui.field(f.label)!;
        field.focus();
        field.value = f.value;
        for (const type of ['input', 'change']) field.dispatchEvent(new Event(type, { bubbles: true }));
        // Once the page has drawn what was typed.
        await new Promise((r) => setTimeout(r, 50));
        field.dispatchEvent(new Event('blur'));
      },
      { label, value },
    );
  }

  /** The recording time as the toolbar shows it; empty when nothing records. */
  timer = () => this.evaluate(() => document.querySelector('[role=timer]')?.textContent ?? '');
  /** Starts a recording from the tone that stands in for the microphone, and waits until it has run `seconds`. */
  async record(seconds: number): Promise<void> {
    await this.request('allow-microphone');
    await this.click('New Recording');
    await this.recorded(seconds);
  }
  async recorded(seconds: number): Promise<void> {
    const shown = async () => {
      const [minutes, rest] = (await this.timer()).split(':').map(Number);
      return (minutes ?? 0) * 60 + (rest ?? 0);
    };
    await expect.poll(shown, { timeout: 15_000 + seconds * 1500 }).toBeGreaterThanOrEqual(seconds);
  }
  async stopRecording(): Promise<void> {
    await this.click('Stop Recording');
    await expect.poll(() => this.status()).toContain('Saved');
  }
}

export interface Launch {
  readonly args?: readonly string[];
  /** Whether to open the test's memo folder; without it the app asks, as at first start. */
  readonly folder?: boolean;
  /** False for a run with no variables of ours. */
  readonly own?: boolean;
}

export interface Desktop {
  /** A folder of this test's own, with everything below in it. */
  readonly temp: string;
  readonly profile: string;
  readonly documents: string;
  /** The memo folder a run opens. */
  readonly folder: string;
  launch(options?: Launch): DesktopPage;
}

export const test = base.extend<{ desktop: Desktop }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright reads fixture names from this pattern.
  desktop: async ({}, use) => {
    // realpath: macOS's temp folder is behind a symlink, and the app may report the real path.
    const temp = realpathSync(mkdtempSync(path.join(tmpdir(), 'voxlet-e2e-')));
    const profile = path.join(temp, 'profile');
    const documents = path.join(temp, 'Documents');
    const folder = path.join(documents, 'Voxlet');
    mkdirSync(folder, { recursive: true });
    const apps: DesktopPage[] = [];
    const launch = ({ args = [], folder: opened = true, own = true }: Launch = {}) => {
      const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: temp };
      for (const name of Object.keys(env)) if (name.startsWith('VOXLET_')) delete env[name];
      if (own) {
        Object.assign(env, { VOXLET_HEADLESS: '1', VOXLET_USER_DATA: profile, VOXLET_DOCUMENTS: documents });
        if (opened) env.VOXLET_FOLDER = folder;
      } else if (!args.includes('--headless')) throw new Error('A check never shows the app.');
      const app = new DesktopPage(env, args);
      apps.push(app);
      return app;
    };
    await use({ temp, profile, documents, folder, launch });
    for (const app of apps) await app.stop();
    if (existsSync(folder)) chmodSync(folder, 0o700);
    rmSync(temp, { recursive: true, force: true });
    removeStorage(profile);
  },
});

/** The web view keeps a store for each profile, named for it (`check_storage` in window.rs): removes this one's. */
function removeStorage(profile: string): void {
  if (process.platform !== 'darwin') return;
  const hex = createHash('sha256').update(profile).digest('hex');
  const id = [0, 8, 12, 16, 20].map((at, i) => hex.slice(at, [8, 12, 16, 20, 32][i])).join('-');
  rmSync(path.join(homedir(), 'Library/WebKit/voxlet/WebsiteDataStore', id), {
    recursive: true,
    force: true,
  });
}

/** Puts a memo in a folder, as another computer would; its sound is a tone unless `audio` gives a file of its own. */
export function putMemo(
  folder: string,
  title: string,
  {
    seconds = 2,
    minute = 0,
    audio,
  }: { seconds?: number; minute?: number; audio?: { ext: string; bytes: Uint8Array } } = {},
): string {
  const at = String(minute).padStart(2, '0');
  const name = `2026-11-16 09${at} ${title}`;
  const file = `${name}.${audio?.ext ?? 'wav'}`;
  writeFileSync(path.join(folder, file), audio?.bytes ?? toneWav(seconds));
  const id = `m_20261116T09${at}00Z_0000${at}`;
  const memo = { title, created: `2026-11-16T09:${at}:00Z`, durationMs: seconds * 1000, audio: file, id };
  writeFileSync(path.join(folder, `${name}.json`), memoJson(memo));
  return name;
}

export interface SavedMemo {
  readonly title: string;
  readonly durationMs: number;
  readonly audio: string;
  readonly mime: string;
  readonly peaks: string;
  readonly source?: string;
}

/** What the folder's metadata files say. */
export const savedMemos = (folder: string): SavedMemo[] =>
  readdirSync(folder)
    .filter((name) => name.endsWith('.json') && !name.startsWith('.'))
    .map((name) => JSON.parse(readFileSync(path.join(folder, name), 'utf8')) as SavedMemo);

/** What a recording of the sliding tone (`quiet.js`) holds. */
export interface Heard {
  readonly seconds: number;
  /** When the first sound of it was made, in seconds since the tone began. */
  readonly from: number;
  /** When the last was. */
  readonly to: number;
  /** The most any moment is off from where it belongs, in seconds: a gap or a skip shows as at least its length. */
  readonly drift: number;
  /** How many tenths of a second are silent. */
  readonly silent: number;
}

/** Listens to a recording of the sliding tone: its pitch tells when each moment was recorded. */
export function listen(app: DesktopApp, file: string): Promise<Heard> {
  return app.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const sound = await new OfflineAudioContext(1, 1, 48_000).decodeAudioData(bytes.buffer);
    const samples = sound.getChannelData(0);
    const step = sound.sampleRate / 10;
    const times: { at: number; made: number }[] = [];
    let silent = 0;
    for (let start = 0; start + step <= samples.length; start += step) {
      // The pitch between the first and the last upward crossing of zero, each placed between its two samples.
      let [first, last, count, peak] = [-1, -1, -1, 0];
      for (let i = start + 1; i < start + step; i++) {
        const [a, b] = [samples[i - 1]!, samples[i]!];
        peak = Math.max(peak, Math.abs(b));
        if (a >= 0 || b < 0) continue;
        last = i - 1 + a / (a - b);
        if (first < 0) first = last;
        count++;
      }
      if (peak < 0.01 || count < 1) {
        silent++;
        continue;
      }
      const pitch = (count * sound.sampleRate) / (last - first);
      const at = (first + last) / 2 / sound.sampleRate;
      times.push({ at, made: (pitch - 500) / voxletQuiet.SLIDE });
    }
    // The ends fade in and out of the encoder, so the middle says where the recording lies.
    const off = times.map((t) => t.made - t.at).sort((a, b) => a - b);
    const start = off[off.length >> 1]!;
    const inner = times.slice(1, -1);
    return {
      seconds: sound.duration,
      from: start + times[0]!.at - 0.05,
      to: start + times.at(-1)!.at + 0.05,
      drift: Math.max(...inner.map((t) => Math.abs(t.made - t.at - start))),
      silent,
    };
  }, readFileSync(file).toString('base64'));
}
