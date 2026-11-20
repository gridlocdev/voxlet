/**
 * Headless runs: an uncaught exception or unhandled rejection in the main process would make Electron show its
 * “A JavaScript error occurred in the main process” dialog on the owner's screen. Imported first in main.ts, so
 * the handlers are in place before any other code runs. They write the error to stderr and exit with 1 instead.
 * No Electron imports, so the tests run it in Node.
 */
import { isHeadless } from './headless.ts';

/** What the guard needs from the process. */
export interface GuardedProcess {
  on(event: 'uncaughtException' | 'unhandledRejection', listener: (error: unknown) => void): unknown;
  exit(code: number): never;
}

export function exitOnCrash(proc: GuardedProcess, write: (text: string) => void): void {
  const fail = (what: string) => (error: unknown) => {
    const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
    write(`Voxlet main process: ${what}: ${detail}\n`);
    proc.exit(1);
  };
  proc.on('uncaughtException', fail('uncaught exception'));
  proc.on('unhandledRejection', fail('unhandled rejection'));
}

if (isHeadless(process.argv, process.env)) exitOnCrash(process, (text) => process.stderr.write(text));
