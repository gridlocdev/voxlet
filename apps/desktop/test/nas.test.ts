import { describe, expect, it } from 'vitest';
import { nasRequest } from '../src/index.ts';

const ok = {
  url: 'http://nas.local:8080/api/manifest',
  method: 'GET',
  headers: [['Authorization', 'Bearer x']],
  body: null,
};

describe('NAS calls from the page (PRD §12)', () => {
  it('passes a call to a NAS server’s /api', () => {
    expect(nasRequest(ok)).toMatchObject({ url: ok.url, method: 'GET' });
    expect(nasRequest({ ...ok, method: 'PUT', body: new Uint8Array([1]) })?.body).toEqual(
      new Uint8Array([1]),
    );
  });

  it('refuses anything else', () => {
    for (const bad of [
      null,
      { ...ok, url: 'file:///etc/passwd' },
      { ...ok, url: 'http://nas.local/other' },
      { ...ok, url: 'http://u:p@nas.local/api/x' },
      { ...ok, url: 'not a url' },
      { ...ok, method: 'PATCH' },
      { ...ok, headers: [['a']] },
      { ...ok, body: 3 },
    ])
      expect(nasRequest(bad)).toBeNull();
  });
});
