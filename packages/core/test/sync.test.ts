import { describe, expect, it } from 'vitest';
import { syncPlan, syncSteps, type SyncFiles } from '../src/index.ts';

const A: SyncFiles = { 'a.webm': 'v1', 'a.json': 'm1' };
const A2: SyncFiles = { 'a.webm': 'v1', 'a.json': 'm2' };
const A3: SyncFiles = { 'a.webm': 'v1', 'a.json': 'm3' };
const side = (entries: Record<string, SyncFiles>) => new Map(Object.entries(entries));
const plan = (b: Record<string, SyncFiles>, l: Record<string, SyncFiles>, r: Record<string, SyncFiles>) =>
  syncPlan(side(b), side(l), side(r));

describe('the sync plan (PRD §12)', () => {
  it('copies a memo changed or new on one side only to the other', () => {
    expect(plan({ x: A }, { x: A2 }, { x: A })).toEqual([{ kind: 'push', id: 'x' }]);
    expect(plan({ x: A }, { x: A }, { x: A2 })).toEqual([{ kind: 'pull', id: 'x' }]);
    expect(plan({}, { x: A }, {})).toEqual([{ kind: 'push', id: 'x' }]);
    expect(plan({}, {}, { x: A })).toEqual([{ kind: 'pull', id: 'x' }]);
  });

  it('trashes on the other side a memo deleted on one and unchanged on the other', () => {
    expect(plan({ x: A }, {}, { x: A })).toEqual([{ kind: 'trash-remote', id: 'x' }]);
    expect(plan({ x: A }, { x: A }, {})).toEqual([{ kind: 'trash-local', id: 'x' }]);
  });

  it('asks when both sides changed, or one deleted what the other changed', () => {
    expect(plan({ x: A }, { x: A2 }, { x: A3 })).toEqual([
      { kind: 'conflict', id: 'x', local: 'changed', remote: 'changed' },
    ]);
    expect(plan({ x: A }, {}, { x: A2 })).toEqual([
      { kind: 'conflict', id: 'x', local: 'deleted', remote: 'changed' },
    ]);
    expect(plan({ x: A }, { x: A2 }, {})).toEqual([
      { kind: 'conflict', id: 'x', local: 'changed', remote: 'deleted' },
    ]);
    expect(plan({}, { x: A }, { x: A2 })).toEqual([
      { kind: 'conflict', id: 'x', local: 'changed', remote: 'changed' },
    ]);
  });

  it('takes the same change made on both sides, and forgets a memo gone from both', () => {
    expect(plan({ x: A }, { x: A2 }, { x: A2 })).toEqual([{ kind: 'same', id: 'x' }]);
    expect(plan({ x: A }, {}, {})).toEqual([{ kind: 'forget', id: 'x' }]);
  });
});

describe('the steps that copy one memo (PRD §12)', () => {
  it('moves a renamed file instead of copying it, then copies audio before metadata, then deletes', () => {
    const before = { 'Old.webm': 'v1', 'Old.json': 'm1', 'Old.txt': 't1' };
    const after = { 'Work/New.webm': 'v1', 'Work/New.json': 'm2', 'Work/New.m4a': 'v9' };
    expect(syncSteps(after, before)).toEqual({
      moves: [{ from: 'Old.webm', to: 'Work/New.webm' }],
      copies: ['Work/New.m4a', 'Work/New.json'],
      removes: ['Old.json', 'Old.txt'],
    });
    expect(syncSteps(A, A)).toEqual({ moves: [], copies: [], removes: [] });
  });
});
