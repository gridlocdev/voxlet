import { describe, expect, it } from 'vitest';
import { rovingStep } from '../src/index.ts';

describe('moving through a list, menu or choice group by key', () => {
  it('steps with the arrows, jumps with Home and End, and ignores other keys', () => {
    expect(rovingStep('ArrowDown', 1, 4, false)).toBe(2);
    expect(rovingStep('ArrowRight', 1, 4, false)).toBe(2);
    expect(rovingStep('ArrowUp', 1, 4, false)).toBe(0);
    expect(rovingStep('ArrowLeft', 1, 4, false)).toBe(0);
    expect(rovingStep('Home', 2, 4, false)).toBe(0);
    expect(rovingStep('End', 0, 4, false)).toBe(3);
    expect(rovingStep('Enter', 1, 4, false)).toBeNull();
  });

  it('stops at the ends, or wraps round when asked', () => {
    expect(rovingStep('ArrowDown', 3, 4, false)).toBe(3);
    expect(rovingStep('ArrowUp', 0, 4, false)).toBe(0);
    expect(rovingStep('ArrowDown', 3, 4, true)).toBe(0);
    expect(rovingStep('ArrowUp', 0, 4, true)).toBe(3);
  });

  it('starts at the near end when nothing is current, and does nothing when there is nothing', () => {
    expect(rovingStep('ArrowDown', -1, 4, false)).toBe(0);
    expect(rovingStep('ArrowUp', -1, 4, false)).toBe(3);
    expect(rovingStep('ArrowDown', 0, 0, true)).toBeNull();
  });
});
