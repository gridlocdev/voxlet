/**
 * Recording from the window (PRD §5): starting, pausing and stopping, saving into the folder it started in, keeping
 * a recording whose save failed (Try Again), and what closing the window does with one going.
 */
import { signal } from '@preact/signals';
import {
  RecordingError,
  SystemAudioError,
  type Library,
  type Recorder,
  type Recording,
  type Settings,
} from '@voxlet/ui';
import type { RecordingSource } from '@voxlet/core';
import { message } from './edits.ts';
import type { MicAccess, Notice } from './host.ts';
import { Spools } from './spools.ts';

/** What recording needs from the window. */
export interface RecordingsHost {
  readonly recorder: Recorder;
  readonly mic: MicAccess | null;
  /** Opens the system's privacy settings for system audio (§5.5); null where there are none. */
  readonly systemAudioSettings: (() => void) | null;
  readonly timeZone: string | undefined;
  library(): Library | null;
  settings(): Settings;
  update(patch: Partial<Settings>): void;
  /** Why New Recording is off, or null when it's on. */
  recordBlocked(): string | null;
  /** The sidebar's folder, where a new recording goes. */
  recordFolder(): string;
  pausePlayback(): void;
  say(text: string, options?: Omit<Notice, 'text'>): void;
  /** Tells screen readers. */
  announce(text: string): void;
  select(key: string | null): Promise<void>;
  /** Transcribes a new memo when Settings asks for it. */
  transcribe(key: string): void;
  /** Counts work as under way, so closing waits for it. */
  track(work: Promise<void>): Promise<void>;
  /** The work under way now. */
  pending(): readonly Promise<void>[];
  /** Waits for the work under way; true when nothing recorded is left unsaved. */
  whenSaved(): Promise<boolean>;
}

/** Where a recording is saved: a memo folder, and the folder in it (`''` for Unfiled). */
type Target = { readonly library: Library; readonly folder: string };

export class Recordings {
  /** Recordings whose save failed, kept for Try Again (§5.4). */
  readonly unsaved = signal<readonly Recording[]>([]);
  readonly #host: RecordingsHost;
  readonly #spools: Spools;
  /** The stop and save under way, from stop() until the files are written or the recording is kept unsaved. */
  #stopping: Promise<void> | null = null;
  /** Where the recording in progress goes: the memo folder open when it started, and the sidebar's folder. */
  #target: Target | null = null;

  constructor(host: RecordingsHost) {
    this.#host = host;
    this.#spools = new Spools(
      () => this.#target?.library.store,
      (e) =>
        host.say(`Recording goes on, but isn’t kept safe against a crash: ${message(e)}`, { tone: 'error' }),
    );
    host.recorder.onForcedStop = (reason) => void this.stop(reason);
    host.recorder.onChunk = (chunk, source) => this.#spools.add(chunk, source);
  }

  /** The recordings this window is spooling, which recovery leaves alone. */
  spoolIds(): ReturnType<Spools['ids']> {
    return this.#spools.ids();
  }

  /** What a new recording records from (§5.5): the setting, or the microphone where system audio isn't offered. */
  source(): RecordingSource {
    return this.#host.recorder.systemAudio ? this.#host.settings().recordFrom : 'mic';
  }

  /** ⌘N: starts a recording, or stops and saves the one going. */
  async toggle(): Promise<void> {
    const state = this.#host.recorder.state.peek();
    if (state === 'recording' || state === 'paused') return this.stop();
    if (state !== 'idle') return;
    const blocked = this.#host.recordBlocked();
    if (blocked) {
      this.#host.say(blocked, { tone: 'error' });
      return;
    }
    const source = this.source();
    const mic = this.#host.mic;
    if (source !== 'system' && mic && !(await mic.ask())) {
      this.#host.say('Voxlet can’t use the microphone.', {
        tone: 'error',
        action: { label: 'Open Privacy Settings', run: () => mic.openSettings() },
      });
      return;
    }
    this.#host.pausePlayback();
    const s = this.#host.settings();
    try {
      const library = this.#host.library();
      this.#target = library && { library, folder: this.#host.recordFolder() };
      const { usedDefault } = await this.#host.recorder.start(
        {
          deviceId: s.inputDevice,
          echoCancellation: s.echoCancellation,
          noiseSuppression: s.noiseSuppression,
          autoGain: s.autoGain,
        },
        source,
      );
      if (source === 'both' && !s.headphonesTold) {
        // Once: without headphones, the microphone also hears the other side from the speakers.
        this.#host.update({ headphonesTold: true });
        this.#host.say('Use headphones so the other side isn’t recorded twice.', { sticky: true });
      } else if (usedDefault)
        this.#host.say(
          `Using the default microphone; ${s.inputLabel ?? 'the chosen microphone'} isn’t connected.`,
        );
      else this.#host.announce('Recording.');
    } catch (e) {
      this.#target = null;
      const settings = this.#host.systemAudioSettings;
      if (e instanceof SystemAudioError && e.refused && settings) {
        this.#host.say(e.message, {
          tone: 'error',
          action: { label: 'Open Privacy Settings', run: settings },
        });
        return;
      }
      this.#host.say(e instanceof RecordingError ? e.message : `Couldn’t start recording: ${message(e)}`, {
        tone: 'error',
      });
    }
  }

  /** ⌘⇧P: pauses or resumes the recording. */
  togglePause(): void {
    const state = this.#host.recorder.state.peek();
    if (state === 'recording') {
      this.#host.recorder.pause();
      this.#host.announce('Recording paused.');
    } else if (state === 'paused') {
      this.#host.recorder.resume();
      this.#host.announce('Recording.');
    }
  }

  /**
   * Stops and saves; `reason` says why when the user didn't stop it (§5.1, §5.4). While a stop is already under
   * way this waits for it, so a second ⌘N, Space or close never loses the first.
   */
  stop(reason?: string): Promise<void> {
    const state = this.#host.recorder.state.peek();
    if (state !== 'recording' && state !== 'paused') return this.#stopping ?? Promise.resolve();
    const stopping = this.#host.track(this.#stopAndSave(reason));
    this.#stopping = stopping;
    void stopping.then(() => {
      if (this.#stopping === stopping) this.#stopping = null;
    });
    return stopping;
  }

  /** The computer is going to sleep: stop and save what was captured (§5.4). */
  suspend(): Promise<void> {
    return this.stop('Recording stopped: the computer went to sleep.');
  }

  async #stopAndSave(reason?: string): Promise<void> {
    const target = this.#target;
    this.#target = null;
    let recording;
    try {
      recording = await this.#host.recorder.stop();
    } catch (e) {
      this.#host.say(message(e), { tone: 'error' });
      await this.#spools.drop(this.#spools.take());
      return;
    }
    const spool = this.#spools.take();
    if (!recording) {
      this.#host.say('Recording too short.');
      await this.#spools.drop(spool);
      return;
    }
    if (spool) this.#spools.keep(recording, spool);
    await this.#save(recording, reason, target);
  }

  /** Saves one recording; on failure keeps it with Try Again, so nothing recorded is lost. */
  async #save(recording: Recording, reason?: string, target?: Target | null): Promise<boolean> {
    const keep = () => {
      if (!this.unsaved.peek().includes(recording)) this.unsaved.value = [...this.unsaved.peek(), recording];
    };
    // Try Again saves into the folder open now; a fresh recording into the one it was started in.
    const library = target?.library ?? this.#host.library();
    if (!library) {
      keep();
      this.#sayUnsaved('no memo folder is open');
      return false;
    }
    try {
      const key = await library.save(recording, {
        folder: target?.folder ?? '',
        ...(this.#host.timeZone ? { timeZone: this.#host.timeZone } : {}),
      });
      this.unsaved.value = this.unsaved.peek().filter((r) => r !== recording);
      await this.#spools.saved(recording);
      if (this.#host.settings().autoTranscribe) this.#host.transcribe(key);
      if (library !== this.#host.library()) {
        this.#host.say(`Saved into “${library.store.name}”.`);
        return true;
      }
      await this.#host.select(key);
      const title = library.find(key)?.title ?? 'the recording';
      if (reason) this.#host.say(reason, { sticky: true });
      else this.#host.say(`Saved “${title}”.`);
      return true;
    } catch (e) {
      keep();
      this.#sayUnsaved(message(e));
      return false;
    }
  }

  #sayUnsaved(why: string): void {
    this.#host.say(`The recording couldn’t be saved: ${why}`, {
      tone: 'error',
      action: { label: 'Try Again', run: () => void this.saveUnsaved() },
    });
  }

  /** Try Again: saves every recording kept after a failed save, oldest first. Waits for a save under way. */
  saveUnsaved(): Promise<void> {
    const before = this.#host.pending();
    return this.#host.track(
      (async () => {
        await Promise.all(before);
        for (const recording of this.unsaved.peek()) if (!(await this.#save(recording))) return;
      })(),
    );
  }

  /** True while closing would lose a recording: one is going, being saved, or kept after a failed save. */
  get unsafeToClose(): boolean {
    return (
      this.#host.recorder.state.peek() !== 'idle' ||
      this.#host.pending().length > 0 ||
      this.unsaved.peek().length > 0
    );
  }

  /** The unsaved recordings the last close warned about; closing again with the same ones throws them away. */
  #warnedOnClose: readonly Recording[] | null = null;

  /**
   * Closing the window (§5.4): stops and saves a recording in progress. True when the window may close: nothing is
   * left unsaved, or the user already closed once with the same recordings unsaved and was warned.
   */
  async prepareToClose(): Promise<boolean> {
    if (this.#host.recorder.state.peek() !== 'idle') await this.stop();
    if (await this.#host.whenSaved()) return true;
    const unsaved = this.unsaved.peek();
    if (this.#warnedOnClose === unsaved) return true;
    this.#warnedOnClose = unsaved;
    const what = unsaved.length === 1 ? 'A recording' : `${unsaved.length} recordings`;
    this.#host.say(`${what} couldn’t be saved. Close again to throw away, or try again.`, {
      tone: 'error',
      action: { label: 'Try Again', run: () => void this.saveUnsaved() },
    });
    return false;
  }
}
