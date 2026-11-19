import { describe, expect, it } from 'vitest';
import { CRASH_RELOADS, CloseHandshake, isCloseAnswer, reloadAfterCrash } from '../src/index.ts';

function handshake() {
  const log: string[] = [];
  const close = new CloseHandshake({
    ask: () => log.push('ask'),
    startTimer: () => log.push('start'),
    stopTimer: () => log.push('stop'),
    close: () => log.push('close'),
    cancelQuit: () => log.push('cancel-quit'),
  });
  return { close, log };
}

describe('CloseHandshake', () => {
  it('asks the page once, and closes when it says so', () => {
    const { close, log } = handshake();
    expect(close.onClose()).toBe(false);
    expect(close.onClose()).toBe(false);
    close.answer('close');
    expect(close.onClose()).toBe(true);
    expect(log).toEqual(['ask', 'start', 'stop', 'close']);
  });

  it('waits past the timeout for a page that is saving', () => {
    const { close, log } = handshake();
    close.onClose();
    close.answer('hold');
    close.timedOut();
    expect(log).not.toContain('close');
    close.answer('close');
    expect(log.at(-1)).toBe('close');
  });

  it('closes a page that never answers', () => {
    const { close, log } = handshake();
    close.onClose();
    close.timedOut();
    expect(log.at(-1)).toBe('close');
  });

  it('stays open when the page kept an unsaved recording, and asks again next time', () => {
    const { close, log } = handshake();
    close.onClose();
    close.answer('hold');
    close.answer('stay');
    expect(log).toEqual(['ask', 'start', 'stop', 'stop', 'cancel-quit']);
    close.timedOut();
    expect(close.onClose()).toBe(false);
    expect(log.slice(-2)).toEqual(['ask', 'start']);
  });

  it('closes when the page is gone while closing or quitting, not otherwise', () => {
    const idle = handshake();
    expect(idle.close.pageGone(false)).toBe(false);
    expect(idle.log).toEqual([]);
    const held = handshake();
    held.close.onClose();
    held.close.answer('hold');
    held.close.pageGone(false);
    expect(held.log.at(-1)).toBe('close');
  });

  it('ignores answers nobody asked for', () => {
    const { close, log } = handshake();
    close.answer('close');
    expect(log).toEqual([]);
    expect(isCloseAnswer('close')).toBe(true);
    expect(isCloseAnswer('quit')).toBe(false);
  });
});

describe('reloadAfterCrash', () => {
  it('reloads a crashed page, but not one that keeps crashing', () => {
    expect(reloadAfterCrash([], 0)).toBe(true);
    const recent = Array.from({ length: CRASH_RELOADS }, (_, i) => i * 1000);
    expect(reloadAfterCrash(recent, 10_000)).toBe(false);
    expect(reloadAfterCrash(recent, 120_000)).toBe(true);
  });
});
