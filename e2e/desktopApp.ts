// Drives the desktop app for the checks. The app is a native program around the system's web view, which
// Playwright can't attach to, so a debug build answers requests on its stdin (apps/desktop/src-tauri/src/checks.rs).
import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const BINARY = fileURLToPath(
  new URL(
    `../apps/desktop/src-tauri/target/debug/voxlet${process.platform === 'win32' ? '.exe' : ''}`,
    import.meta.url,
  ),
);

/** What a headless run would have shown or opened (`HeadlessLog` in main.rs). */
export interface HeadlessLog {
  /** Links and System Settings panes. */
  readonly opened: readonly string[];
  /** Dialogs and permission questions. */
  readonly dialogs: readonly string[];
  /** How often the window would have come to the front. */
  readonly shows: number;
  /** What the mouse did on the title bar. */
  readonly titleBar: readonly string[];
}

export interface WindowInfo {
  readonly title: string;
  readonly visible: boolean;
  readonly dark: boolean;
  /** How far down the middle of the traffic lights is (macOS only). */
  readonly lights: number | null;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface Waiting {
  resolve(value: unknown): void;
  reject(error: Error): void;
}

export class DesktopApp {
  readonly process: ChildProcess;
  stderr = '';
  readonly exited: Promise<number | null>;
  readonly #waiting = new Map<number, Waiting>();
  #next = 1;

  constructor(env: NodeJS.ProcessEnv, args: readonly string[] = []) {
    this.process = spawn(BINARY, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
    this.process.stderr!.on('data', (chunk: Buffer) => (this.stderr += chunk.toString()));
    createInterface({ input: this.process.stdout! }).on('line', (line) => {
      const reply = JSON.parse(line) as { id: number; value?: unknown; error?: string };
      const waiting = this.#waiting.get(reply.id);
      this.#waiting.delete(reply.id);
      if (reply.error !== undefined) waiting?.reject(new Error(reply.error));
      else waiting?.resolve(reply.value);
    });
    this.exited = new Promise((resolve) => {
      this.process.once('exit', (code) => {
        for (const w of this.#waiting.values())
          w.reject(new Error(`The app quit (${code}).\n${this.stderr}`));
        this.#waiting.clear();
        resolve(code);
      });
    });
  }

  request(op: string, arg = ''): Promise<unknown> {
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      this.#waiting.set(id, { resolve, reject });
      this.process.stdin!.write(`${JSON.stringify({ id, op, arg })}\n`);
    });
  }

  /** Runs `fn` in the page with `arg`, waiting for a promise it returns. */
  async evaluate<A, R>(fn: (arg: A) => R | Promise<R>, arg?: A): Promise<R> {
    const slot = `check${this.#next}`;
    await this.request(
      'eval',
      `globalThis.${slot} = null; Promise.resolve().then(() => (${fn.toString()})(${JSON.stringify(arg) ?? ''}))
        .then((value) => ({ value }), (e) => ({ error: String(e) })).then((r) => { globalThis.${slot} = r; }); true`,
    );
    for (;;) {
      const done = (await this.request('eval', `globalThis.${slot}`)) as { value: R; error?: string } | null;
      if (done?.error !== undefined) throw new Error(done.error);
      if (done) return done.value;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  /** Presses the button called `name`, in the dialog called `dialog` if given; false when there's no such button. */
  clickButton = (name: string, dialog?: string) =>
    this.evaluate(
      (want) => {
        const title = (d: Element) => document.getElementById(d.getAttribute('aria-labelledby') ?? '');
        const dialogs = [...document.querySelectorAll('[role=dialog]')];
        const root = want.dialog
          ? dialogs.find((d) => (title(d)?.textContent ?? d.getAttribute('aria-label')) === want.dialog)
          : document;
        const buttons = [...(root?.querySelectorAll('button') ?? [])];
        const named = (b: Element) => b.getAttribute('aria-label') ?? b.textContent?.trim();
        const button = buttons.find((b) => named(b) === want.name);
        button?.click();
        return button !== undefined;
      },
      { name, dialog },
    );

  /** Types into the focused field, as the keyboard does. */
  type = (text: string) =>
    this.evaluate((t) => {
      for (const key of t) {
        const target = document.activeElement ?? document.body;
        const down = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
        if (target.dispatchEvent(down)) document.execCommand('insertText', false, key);
      }
    }, text);

  /** Presses one key, with ⌘ (Ctrl elsewhere) when `mod` is set. */
  press = (key: string, mod = false) =>
    this.evaluate(
      (k) => {
        const held = k.mac ? { metaKey: k.mod } : { ctrlKey: k.mod };
        const init = { key: k.key, code: k.code, bubbles: true, cancelable: true, ...held };
        (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', init));
      },
      {
        key,
        code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
        mod,
        mac: process.platform === 'darwin',
      },
    );

  window = () => this.request('window') as Promise<WindowInfo>;
  log = () => this.request('log') as Promise<HeadlessLog>;
  clickMenu = (command: string) => this.request('click', command);
  menu = () => this.request('menu') as Promise<{ menu: string; items: string[] }[]>;
  profile = () => this.request('profile') as Promise<string>;
  /** What went wrong on the page so far (headless.js). */
  errors = () => this.evaluate(() => (globalThis as unknown as { pageErrors: string[] }).pageErrors);

  /** Ends the run without asking the page; a run that hangs is killed. */
  async stop(): Promise<void> {
    this.process.stdin?.end();
    const late = setTimeout(() => this.process.kill('SIGKILL'), 3000);
    await this.exited;
    clearTimeout(late);
  }

  /** Quits by closing the window, as ⌘Q does, or as the Dock and a shutdown do, and waits for the app to end. */
  async quit(how: 'close' | 'menu' | 'terminate' = 'close'): Promise<void> {
    if (this.process.exitCode !== null) return;
    (how === 'menu' ? this.clickMenu('app:quit') : this.request(how)).catch(() => {});
    await this.exited;
  }
}
