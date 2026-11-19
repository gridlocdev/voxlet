import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const config = readFileSync(new URL('../electron-builder.yml', import.meta.url), 'utf8');
const fuse = (name: string) => new RegExp(`^  ${name}: (true|false)$`, 'm').exec(config)?.[1];

describe('the packaged app', () => {
  it('turns off running as Node, Node options and the inspector, and checks its own code', () => {
    expect(fuse('runAsNode')).toBe('false');
    expect(fuse('enableNodeOptionsEnvironmentVariable')).toBe('false');
    expect(fuse('enableNodeCliInspectArguments')).toBe('false');
    expect(fuse('enableEmbeddedAsarIntegrityValidation')).toBe('true');
    expect(fuse('onlyLoadAppFromAsar')).toBe('true');
  });
});
