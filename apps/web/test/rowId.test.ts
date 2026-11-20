import { describe, expect, it } from 'vitest';
import { memoRowId } from '../src/index.ts';

describe('memo row ids', () => {
  it('hold no spaces or slashes, and keep keys apart', () => {
    const keys = ['Work/2026-11-19 1432 Idea', '2026-11-19 1432 Idea', '2026-11-19_201432_20Idea', 'Café ☕'];
    const ids = keys.map(memoRowId);
    for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(new Set(ids).size).toBe(keys.length);
    expect(memoRowId('a b')).toBe('vx-memo-a_20_b');
  });
});
