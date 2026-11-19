import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { HeadlessLog, dataPaths, headlessPaths, isHeadless, staleProfiles } from '../src/index.ts';

describe('isHeadless', () => {
  it('takes the --headless flag or VOXLET_HEADLESS=1', () => {
    expect(isHeadless(['electron', 'out/main.js', '--headless'], {})).toBe(true);
    expect(isHeadless(['electron', 'out/main.js'], { VOXLET_HEADLESS: '1' })).toBe(true);
    expect(isHeadless(['electron', 'out/main.js'], { VOXLET_HEADLESS: '0' })).toBe(false);
    expect(isHeadless(['electron', 'out/main.js'], {})).toBe(false);
  });
});

describe('headlessPaths', () => {
  it('uses a throwaway profile, with the offered Documents folder inside it', () => {
    const paths = headlessPaths(dataPaths({}), () => '/tmp/voxlet-headless-x');
    expect(paths).toMatchObject({
      userData: '/tmp/voxlet-headless-x',
      documents: path.join('/tmp/voxlet-headless-x', 'Documents'),
      temp: '/tmp/voxlet-headless-x',
    });
  });

  it('keeps a profile the run names, and never offers the real Documents folder', () => {
    const made: string[] = [];
    const paths = headlessPaths(dataPaths({ VOXLET_USER_DATA: '/tmp/p' }), () => {
      made.push('x');
      return '/tmp/x';
    });
    expect(made).toEqual([]);
    expect(paths).toMatchObject({
      userData: '/tmp/p',
      documents: path.join('/tmp/p', 'Documents'),
      temp: null,
    });
    const named = headlessPaths(
      dataPaths({ VOXLET_USER_DATA: '/tmp/p', VOXLET_DOCUMENTS: '/tmp/d' }),
      () => '',
    );
    expect(named.documents).toBe('/tmp/d');
  });
});

describe('HeadlessLog', () => {
  it('records what would have been shown, and answers the folder dialog as cancelled by default', () => {
    const log = new HeadlessLog();
    expect(log.chooseFolder).toBeNull();
    log.note('folder-dialog', 'Open Memo Folder');
    expect(log.suppressed).toEqual([{ kind: 'folder-dialog', detail: 'Open Memo Folder' }]);
  });
});

describe('staleProfiles', () => {
  it('sweeps throwaway profiles whose run has ended, and nothing else', () => {
    const running = new Set([200]);
    expect(
      staleProfiles(
        [
          { name: 'voxlet-headless-ended', pid: 100 },
          { name: 'voxlet-headless-running', pid: 200 },
          { name: 'voxlet-headless-new', pid: null },
          { name: 'someone-else', pid: 100 },
        ],
        (pid) => running.has(pid),
      ),
    ).toEqual(['voxlet-headless-ended']);
  });
});
