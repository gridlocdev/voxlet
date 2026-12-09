import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { appFile, dataPaths, defaultParent, iCloudDrive, isAppUrl } from '../src/index.ts';

describe('dataPaths', () => {
  it('moves the app files only when a check asks', () => {
    expect(dataPaths({})).toEqual({ userData: null, documents: null, folder: null });
    expect(
      dataPaths({ VOXLET_USER_DATA: '/tmp/check', VOXLET_DOCUMENTS: '/tmp/docs', VOXLET_FOLDER: 'cal' }),
    ).toEqual({
      userData: path.resolve('/tmp/check'),
      documents: path.resolve('/tmp/docs'),
      folder: path.resolve('cal'),
    });
  });
});

describe('defaultParent', () => {
  const home = '/Users/me';
  const documents = path.join(home, 'Documents');
  const icloud = path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs');
  const asked: string[] = [];
  const has = (present: boolean) => (dir: string) => {
    asked.push(dir);
    return present;
  };

  it('names the root of iCloud Drive', () => {
    expect(iCloudDrive(home)).toBe(icloud);
  });

  it('offers the root of iCloud Drive on a Mac that has it turned on', () => {
    expect(
      defaultParent({ platform: 'darwin', home, documents, overridden: false, exists: has(true) }),
    ).toEqual({
      path: icloud,
      label: 'iCloud Drive',
    });
  });

  it('offers Documents on a Mac without iCloud Drive', () => {
    expect(
      defaultParent({ platform: 'darwin', home, documents, overridden: false, exists: has(false) }),
    ).toEqual({
      path: documents,
      label: 'Documents',
    });
  });

  it('offers Documents on Linux and Windows, without looking for iCloud Drive', () => {
    asked.length = 0;
    for (const platform of ['linux', 'win32'] as const)
      expect(defaultParent({ platform, home, documents, overridden: false, exists: has(true) })).toEqual({
        path: documents,
        label: 'Documents',
      });
    expect(asked).toEqual([]);
  });

  it('never reaches iCloud Drive when a check moved the Documents folder', () => {
    asked.length = 0;
    expect(
      defaultParent({ platform: 'darwin', home, documents: '/tmp/d', overridden: true, exists: has(true) }),
    ).toEqual({ path: '/tmp/d', label: 'Documents' });
    expect(asked).toEqual([]);
  });
});

describe('app:// files', () => {
  const root = path.resolve('/app/web');

  it('serves only inside the web build', () => {
    expect(appFile(root, '/')).toBe(path.join(root, 'index.html'));
    expect(appFile(root, '/assets/index.js')).toBe(path.join(root, 'assets/index.js'));
    expect(appFile(root, '/../main.js')).toBeNull();
    expect(appFile(root, '/%2e%2e/main.js')).toBeNull();
    expect(appFile(root, '/%E0%A4%A')).toBeNull();
  });

  it('trusts only our own page', () => {
    expect(isAppUrl('app://voxlet/index.html')).toBe(true);
    expect(isAppUrl('app://voxlet.evil/index.html')).toBe(false);
    expect(isAppUrl('https://example.com/')).toBe(false);
    expect(isAppUrl(undefined)).toBe(false);
  });
});
