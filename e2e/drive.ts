// Drive the app from the command line for a quick look, instead of writing a one-off browser script.
// Starts the preview server, opens one headless browser with a fake microphone (a generated tone), runs the steps,
// prints what happened.
//
//   just drive [--dark] <step>…
//
//   cmd:<command name>   run a command from the ⌘K menu       key:<chord>     press keys (ControlOrMeta+KeyS: key codes, not letters)
//   type:<text>          type text                           click:<text>    click the first element showing it
//   wait:<text>          wait until the text shows           shot:<name>     screenshot to .e2e-results/drive/
//   aria                 print the page's accessibility tree (cheap to read, names every control)
//   eval:<expression>    print the value of a JavaScript expression in the page
//
// Errors (uncaught, console, failed requests) are printed at the end. A fresh browser profile, never the owner's files.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { chromium, expect } from '@playwright/test';
import { openApp, watchErrors } from './fixtures.ts';
import { BASE_URL, NOW, ROOT, SERVER_COMMAND, fakeMicArgs, writeMicFile } from './server.ts';

const SHOTS = path.join(ROOT, '.e2e-results/drive');
const SERVER_START_MS = 15_000;
/** The pause between steps on the page's clock, as in random use: a focus move the app makes a moment after a
 * key (a dialog taking the keyboard as it opens) lands before the next step, as it would for a person. */
const STEP_PAUSE_MS = 50;

function parseArgs(args: string[]): { dark: boolean; steps: string[] } {
  let dark = false;
  const steps: string[] = [];
  for (const arg of args) {
    if (arg === '--dark') dark = true;
    else steps.push(arg);
  }
  return { dark, steps };
}

async function waitForServer(): Promise<void> {
  const deadline = Date.now() + SERVER_START_MS;
  while (Date.now() < deadline) {
    const up = await fetch(BASE_URL, { signal: AbortSignal.timeout(1000) }).then(
      (response) => response.ok,
      () => false,
    );
    if (up) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`the server did not answer on ${BASE_URL}; run \`just build-web-nas\` first`);
}

const { dark, steps } = parseArgs(process.argv.slice(2));
if (steps.length === 0) {
  console.error('usage: just drive [--dark] cmd:<name> key:<chord> type:<text> shot:<name> aria …');
  process.exit(2);
}

mkdirSync(SHOTS, { recursive: true });
const mic = writeMicFile();
// Its own process group, so stopping it stops pnpm and Vite under it too.
const server = spawn(SERVER_COMMAND, {
  cwd: ROOT,
  shell: true,
  detached: true,
  stdio: ['ignore', 'ignore', 'inherit'],
});
const killServer = () => {
  try {
    if (server.pid) process.kill(-server.pid);
  } catch (e) {
    // ESRCH: it has already stopped.
    if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e;
  }
};
// Stop the server however this ends: Ctrl+C, a kill, or output piped into `head` that closes early (EPIPE).
// Otherwise it keeps the port, and the next run or `just e2e` fails with EADDRINUSE.
const stop = (code: number) => {
  killServer();
  process.exit(code);
};
process.on('SIGINT', () => stop(130));
process.on('SIGTERM', () => stop(143));
process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EPIPE') stop(0);
});

try {
  await waitForServer();
  const browser = await chromium.launch({ args: fakeMicArgs(mic) });
  const page = await browser.newPage({
    baseURL: BASE_URL,
    viewport: { width: 1280, height: 800 },
    colorScheme: dark ? 'dark' : 'light',
    reducedMotion: 'reduce',
    locale: 'en-US',
    timezoneId: 'UTC',
  });
  const errors = watchErrors(page);
  // The same fixed clock as the scenarios.
  await page.clock.install({ time: NOW });
  // The app opens its folder before it draws; a key pressed sooner goes nowhere.
  await openApp(page);

  for (const step of steps) {
    const colon = step.indexOf(':');
    const kind = colon === -1 ? step : step.slice(0, colon);
    const value = colon === -1 ? '' : step.slice(colon + 1);
    console.log(`> ${step}`);
    await page.clock.runFor(STEP_PAUSE_MS);
    switch (kind) {
      case 'cmd':
        await page.keyboard.press('ControlOrMeta+KeyK');
        // Wait for focus in the menu's field: typing sooner is lost. Its options are looked up inside the menu,
        // because list rows can be options too.
        await expect(page.getByRole('dialog', { name: 'Command menu' }).getByRole('combobox')).toBeFocused({
          timeout: 2000,
        });
        await page.keyboard.type(value);
        await page.keyboard.press('Enter');
        break;
      case 'key':
        await page.keyboard.press(value);
        break;
      case 'type':
        await page.keyboard.type(value);
        break;
      case 'click':
        await page.getByText(value).first().click();
        break;
      case 'wait':
        await page.getByText(value).first().waitFor({ timeout: 5000 });
        break;
      case 'shot': {
        const file = path.join(SHOTS, `${value || 'shot'}.png`);
        await page.screenshot({ path: file });
        console.log(`  ${file}`);
        break;
      }
      case 'aria':
        console.log(await page.locator('body').ariaSnapshot());
        break;
      case 'eval':
        console.log(`  ${JSON.stringify(await page.evaluate(value))}`);
        break;
      default:
        throw new Error(`unknown step "${kind}"`);
    }
  }
  console.log(errors.length > 0 ? `errors:\n${errors.join('\n')}` : 'no errors');
  await browser.close();
} finally {
  killServer();
}
