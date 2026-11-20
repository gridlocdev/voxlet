import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { exitOnCrash } from '../src/index.ts';

class FakeProcess extends EventEmitter {
  code: number | null = null;
  exit(code: number): never {
    this.code = code;
    return undefined as never;
  }
}

describe('the headless crash guard', () => {
  it('writes an uncaught exception to stderr and exits with 1', () => {
    const proc = new FakeProcess();
    const written: string[] = [];
    exitOnCrash(proc, (t) => written.push(t));
    proc.emit('uncaughtException', new Error('boom'));
    expect(proc.code).toBe(1);
    expect(written.join('')).toMatch(/uncaught exception: Error: boom/);
  });

  it('does the same for an unhandled rejection, whatever was thrown', () => {
    const proc = new FakeProcess();
    const written: string[] = [];
    exitOnCrash(proc, (t) => written.push(t));
    proc.emit('unhandledRejection', 'just a string');
    expect(proc.code).toBe(1);
    expect(written).toEqual(['Voxlet main process: unhandled rejection: just a string\n']);
  });
});
