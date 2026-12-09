/** Where the desktop app keeps its own files (PRD §14). No Electron imports, so the tests run it in Node. */
import path from 'node:path';

export interface DataPaths {
  /** Overrides Electron's user-data folder, or null for the default. */
  readonly userData: string | null;
  /**
   * Overrides the Documents folder, or null for the real one. When set, first start offers Documents/Voxlet in it and
   * never iCloud Drive.
   */
  readonly documents: string | null;
  /** A memo folder for this run only, not remembered. */
  readonly folder: string | null;
}

/**
 * For checks, which must never touch the owner's files: VOXLET_USER_DATA moves the app's own files (window place,
 * settings, the folder choice), VOXLET_DOCUMENTS the Documents folder it offers (instead of iCloud Drive), and VOXLET_FOLDER opens a
 * memo folder for one run.
 */
export function dataPaths(env: NodeJS.ProcessEnv): DataPaths {
  const at = (v: string | undefined) => (v ? path.resolve(v) : null);
  return {
    userData: at(env.VOXLET_USER_DATA),
    documents: at(env.VOXLET_DOCUMENTS),
    folder: at(env.VOXLET_FOLDER),
  };
}

/** Where first start offers to make the Voxlet folder (PRD §18), and its name in the interface. */
export interface DefaultParent {
  readonly path: string;
  readonly label: 'iCloud Drive' | 'Documents';
}

/** iCloud Drive's root on a Mac, shown in Finder as iCloud Drive. */
export function iCloudDrive(home: string): string {
  return path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs');
}

/**
 * The folder first start offers to make Voxlet in: the root of iCloud Drive on a Mac that has it turned on, otherwise
 * Documents. When a check moved the Documents folder (VOXLET_DOCUMENTS, or a headless run's profile), it is always
 * that folder, so a check never reaches the owner's iCloud Drive.
 */
export function defaultParent(opts: {
  readonly platform: NodeJS.Platform;
  readonly home: string;
  readonly documents: string;
  readonly overridden: boolean;
  readonly exists: (dir: string) => boolean;
}): DefaultParent {
  const icloud = iCloudDrive(opts.home);
  if (!opts.overridden && opts.platform === 'darwin' && opts.exists(icloud))
    return { path: icloud, label: 'iCloud Drive' };
  return { path: opts.documents, label: 'Documents' };
}

/** Only our own page may use the bridge or be navigated to. */
export function isAppUrl(url: string | undefined | null): boolean {
  return typeof url === 'string' && url.startsWith('app://voxlet/');
}

/** The file under `root` that an app:// path names, or null when it would leave `root`. */
export function appFile(root: string, pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const file = path.normalize(path.join(root, decoded === '/' ? '/index.html' : decoded));
  return file.startsWith(root + path.sep) ? file : null;
}
