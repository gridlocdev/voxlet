// Packages the desktop app for this system into `release/`, under the names every release has had
// (Voxlet-1.1.0-mac-arm64.dmg, Voxlet-1.1.0-win-x64.exe, …), which Tauri's own names differ from.
//   node scripts/package.mjs                      for this machine
//   node scripts/package.mjs --dir                the .app only, for local testing (macOS)
//   node scripts/package.mjs --target <triple>    for another processor, such as x86_64-apple-darwin
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const RELEASE = path.join(ROOT, 'release');
const { productName, version } = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

const args = process.argv.slice(2);
const appOnly = args.includes('--dir');
const at = args.indexOf('--target');
const target = at === -1 ? undefined : args[at + 1];
if (at !== -1 && !target) throw new Error('--target needs a Rust target, such as x86_64-apple-darwin.');
const arch = target ? (target.startsWith('aarch64') ? 'arm64' : 'x64') : process.arch;

/** What to build on each system: the bundles, and where each ends up under which name. */
const SYSTEMS = {
  darwin: { bundles: appOnly ? 'app' : 'app,dmg', files: appOnly ? [] : [['dmg', '.dmg', `mac-${arch}`]] },
  win32: { bundles: 'nsis', files: [['nsis', '.exe', `win-${arch}`]] },
  linux: {
    bundles: 'appimage',
    files: [['appimage', '.AppImage', `linux-${arch === 'x64' ? 'x86_64' : arch}`]],
  },
};
const system = SYSTEMS[process.platform];
if (!system) throw new Error(`No package for ${process.platform}.`);

const bundle = path.join(ROOT, 'src-tauri/target', target ?? '', 'release/bundle');
// Earlier versions' packages would be taken for this one's.
rmSync(bundle, { recursive: true, force: true });
// `--ci` keeps the .dmg step from opening a Finder window.
const build = [
  'exec',
  'tauri',
  'build',
  '--ci',
  '--bundles',
  system.bundles,
  ...(target ? ['--target', target] : []),
];
execFileSync('pnpm', build, { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' });

mkdirSync(RELEASE, { recursive: true });
for (const [folder, extension, name] of system.files) {
  const built = readdirSync(path.join(bundle, folder)).find((file) => file.endsWith(extension));
  if (!built) throw new Error(`Tauri made no ${extension} file.`);
  cpSync(
    path.join(bundle, folder, built),
    path.join(RELEASE, `${productName}-${version}-${name}${extension}`),
  );
}
if (process.platform === 'darwin') {
  const app = path.join(bundle, `macos/${productName}.app`);
  const copy = path.join(RELEASE, `mac-${arch}/${productName}.app`);
  rmSync(copy, { recursive: true, force: true });
  // ditto keeps the signature's extended attributes.
  execFileSync('ditto', [app, copy]);
  const zip = path.join(RELEASE, `${productName}-${version}-mac-${arch}.zip`);
  if (!appOnly) execFileSync('ditto', ['-c', '-k', '--keepParent', app, zip]);
}
console.log(`Packaged into ${RELEASE}`);
