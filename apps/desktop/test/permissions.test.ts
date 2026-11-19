import { describe, expect, it } from 'vitest';
import { allowPermission, micDecision } from '../src/index.ts';

describe('allowPermission', () => {
  it('lets our page use the microphone', () => {
    expect(allowPermission('media', 'app://voxlet/index.html', ['audio'])).toBe(true);
    expect(allowPermission('media', 'app://voxlet')).toBe(true);
    expect(allowPermission('audioCapture', 'app://voxlet')).toBe(true);
  });

  it('refuses the camera, other pages and other permissions', () => {
    expect(allowPermission('media', 'app://voxlet/index.html', ['audio', 'video'])).toBe(false);
    expect(allowPermission('media', 'app://voxlet/index.html', ['video'])).toBe(false);
    expect(allowPermission('media', 'app://voxlet/index.html', [])).toBe(false);
    expect(allowPermission('media', 'https://example.com/', ['audio'])).toBe(false);
    expect(allowPermission('media', 'app://voxletx/', ['audio'])).toBe(false);
    expect(allowPermission('media', undefined, ['audio'])).toBe(false);
    expect(allowPermission('notifications', 'app://voxlet')).toBe(false);
    expect(allowPermission('geolocation', 'app://voxlet')).toBe(false);
  });
});

describe('micDecision', () => {
  it('asks macOS once, then follows its answer', () => {
    expect(micDecision('darwin', 'not-determined')).toBe('ask');
    expect(micDecision('darwin', 'granted')).toBe('granted');
    expect(micDecision('darwin', 'denied')).toBe('denied');
    expect(micDecision('darwin', 'restricted')).toBe('denied');
  });

  it('leaves other systems to the page’s own permission', () => {
    expect(micDecision('linux', 'unknown')).toBe('granted');
    expect(micDecision('win32', 'unknown')).toBe('granted');
  });
});
