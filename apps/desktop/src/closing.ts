/**
 * Closing the window (PRD §5.4). The page is asked first; it answers 'hold' while it saves a recording, 'close' when
 * nothing recorded is left unsaved, or 'stay' when a save failed and the user should decide. A page that doesn't
 * answer in time is closed anyway, but a page that said 'hold' is waited for. No Electron imports, so the tests run
 * it in Node.
 */

export type CloseAnswer = 'hold' | 'close' | 'stay';

export function isCloseAnswer(value: unknown): value is CloseAnswer {
  return value === 'hold' || value === 'close' || value === 'stay';
}

export interface CloseActions {
  /** Asks the page whether it may close. */
  ask(): void;
  startTimer(): void;
  stopTimer(): void;
  /** Closes the window for real. */
  close(): void;
  /** The page kept the window open, so a quit in progress stops too. */
  cancelQuit(): void;
}

type State = 'open' | 'asked' | 'held' | 'closing';

export class CloseHandshake {
  #state: State = 'open';
  readonly #act: CloseActions;

  constructor(act: CloseActions) {
    this.#act = act;
  }

  /** The window's close event: true lets it close now, false keeps it open while the page is asked. */
  onClose(): boolean {
    if (this.#state === 'closing') return true;
    if (this.#state === 'open') {
      this.#state = 'asked';
      this.#act.ask();
      this.#act.startTimer();
    }
    return false;
  }

  answer(answer: CloseAnswer): void {
    if (this.#state !== 'asked' && this.#state !== 'held') return;
    if (answer === 'close') return this.#closeNow();
    this.#act.stopTimer();
    if (answer === 'hold') {
      this.#state = 'held';
      return;
    }
    this.#state = 'open';
    this.#act.cancelQuit();
  }

  /** The page didn't answer in time. */
  timedOut(): void {
    if (this.#state === 'asked') this.#closeNow();
  }

  /** The page crashed or was killed: nothing is left to wait for while closing or quitting. */
  pageGone(quitting: boolean): void {
    if (this.#state === 'asked' || this.#state === 'held' || quitting) this.#closeNow();
  }

  #closeNow(): void {
    this.#state = 'closing';
    this.#act.stopTimer();
    this.#act.close();
  }
}
