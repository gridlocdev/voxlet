import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const config = readFileSync(new URL('../electron-builder.yml', import.meta.url), 'utf8');
const fuse = (name: string) => new RegExp(`^  ${name}: (true|false)$`, 'm').exec(config)?.[1];
const macSetting = (name: string) =>
  new RegExp(`^  ${name}: (.+)$`, 'm').exec(config.split(/^mac:$/m)[1]!)?.[1];

describe('the packaged app', () => {
  it('turns off running as Node, Node options and the inspector, and checks its own code', () => {
    expect(fuse('runAsNode')).toBe('false');
    expect(fuse('enableNodeOptionsEnvironmentVariable')).toBe('false');
    expect(fuse('enableNodeCliInspectArguments')).toBe('false');
    expect(fuse('enableEmbeddedAsarIntegrityValidation')).toBe('true');
    expect(fuse('onlyLoadAppFromAsar')).toBe('true');
  });

  it('leaves cookie encryption off: on macOS it adds a Keychain item and can ask the user for access', () => {
    expect(fuse('enableCookieEncryption')).toBeUndefined();
  });

  it('runs on macOS: an ad-hoc signature goes without the hardened runtime', () => {
    // The hardened runtime loads only frameworks from the app's own team; ad-hoc code has none, so dyld refuses
    // Electron Framework and the app dies before any of its code runs.
    if (macSetting('identity') === "'-'") expect(macSetting('hardenedRuntime')).toBe('false');
    else expect(macSetting('hardenedRuntime')).toBe('true');
  });
});
