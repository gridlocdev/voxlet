import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ALLOW_MS, SystemAudioGate, isOurs, systemAudioOffered } from '../src/index.ts';

describe('system audio (PRD §5.5)', () => {
  it('is offered on Windows and macOS 14.2 or later, and always in a headless run', () => {
    expect(systemAudioOffered('darwin', '23.2.0', false)).toBe(true);
    expect(systemAudioOffered('darwin', '25.0.0', false)).toBe(true);
    expect(systemAudioOffered('darwin', '23.1.0', false)).toBe(false);
    expect(systemAudioOffered('darwin', '22.6.0', false)).toBe(false);
    expect(systemAudioOffered('win32', '10.0.22631', false)).toBe(true);
    expect(systemAudioOffered('linux', '6.8.0', false)).toBe(false);
    expect(systemAudioOffered('linux', '6.8.0', true)).toBe(true);
  });

  it('answers one request the page was allowed, and only soon after', () => {
    const gate = new SystemAudioGate();
    expect(gate.take(0)).toBe(false);
    gate.allow(1000);
    expect(gate.open(1000 + ALLOW_MS - 1)).toBe(true);
    expect(gate.take(1000 + ALLOW_MS - 1)).toBe(true);
    expect(gate.take(1001)).toBe(false);
    gate.allow(1000);
    expect(gate.take(1000 + ALLOW_MS)).toBe(false);
  });

  it('is only for our page', () => {
    expect(isOurs('app://voxlet')).toBe(true);
    expect(isOurs('app://voxlet/index.html')).toBe(true);
    expect(isOurs('https://example.com')).toBe(false);
    expect(isOurs(undefined)).toBe(false);
  });

  it('tells macOS why it records the system audio', () => {
    const config = readFileSync(new URL('../electron-builder.yml', import.meta.url), 'utf8');
    expect(config).toMatch(/^ {4}NSAudioCaptureUsageDescription: .*System Audio\.$/m);
  });
});
