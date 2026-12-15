// Browser scenarios: the built web client served by Vite's preview server, with a fake microphone.
// Run with `just e2e` (builds the client first).
import { defineConfig, devices } from '@playwright/test';
import { BASE_URL, ROOT, SERVER_COMMAND, fakeMicArgs, writeMicFile } from './server.ts';

const mic = writeMicFile();

export default defineConfig({
  testDir: '.',
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never', outputFolder: '../.e2e-report' }]] : 'list',
  outputDir: '../.e2e-results/runs',
  // Screenshots are compared on macOS only, against baselines made on the owner's Mac with `just e2e-update`.
  ignoreSnapshots: process.platform !== 'darwin',
  snapshotPathTemplate: '{testDir}/__screenshots__/{testFileName}/{arg}{ext}',
  expect: { toHaveScreenshot: { maxDiffPixelRatio: 0.002, animations: 'disabled', caret: 'hide' } },
  use: {
    baseURL: BASE_URL,
    viewport: { width: 1100, height: 720 },
    colorScheme: 'light',
    reducedMotion: 'reduce',
    locale: 'en-US',
    timezoneId: 'UTC',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'web',
      testIgnore: /desktop.*\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], launchOptions: { args: fakeMicArgs(mic) } },
    },
    // The same scenarios in the engine of the desktop app's web view on a Mac (and of Safari).
    { name: 'webkit', testIgnore: /desktop.*\.spec\.ts/, use: { ...devices['Desktop Safari'] } },
    { name: 'desktop', testMatch: /desktop.*\.spec\.ts/ },
  ],
  webServer: {
    command: SERVER_COMMAND,
    cwd: ROOT,
    url: BASE_URL,
    reuseExistingServer: false,
  },
});
