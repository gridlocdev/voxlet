/**
 * The window's state as signals: the open folder's memos, the selection, the recorder and the player, per-device
 * settings, the open dialog and the status-bar notice. Components read these; commands call the methods.
 */
import { batch, computed, signal, type Signal } from '@preact/signals';
import { MIME_BY_EXTENSION, isAudioExtension, splitPath, type Memo } from '@voxlet/core';
import {
  Player,
  Recorder,
  RecordingError,
  SKIP_MS,
  after,
  stepSpeed,
  type InputDevice,
  type Library,
  type Recording,
  type Settings,
  type SettingsStorage,
  type SyncRemote,
  type Theme,
  type Transcriber,
} from '@voxlet/ui';
import {
  NOTICE_ACTION_MS,
  NOTICE_MS,
  type FolderChooser,
  type FolderPrompt,
  type MicAccess,
  type Notice,
} from './host.ts';
import { Recovery } from './recovery.ts';
import { Edits, message } from './edits.ts';
import { Sidebar } from './sidebar.ts';
import { Syncing } from './syncing.ts';
import { Spools } from './spools.ts';
import { Transcribing } from './transcribing.ts';

export type DialogKind = 'commands' | 'shortcuts' | 'settings' | 'trash' | 'move';

export interface ControllerOptions {
  readonly settings: SettingsStorage;
  readonly version: string;
  /** Milliseconds since the epoch; tests pass a fixed clock. */
  readonly now?: () => number;
  /** The locale for dates; the runtime's when left out. */
  readonly locale?: string;
  /** The zone dates and file names use; the system's when left out. */
  readonly timeZone?: string;
  /** The desktop app: the user picks the memo folder (PRD §18). Absent in the browser. */
  readonly folders?: FolderChooser;
  readonly mic?: MicAccess;
  readonly recorder?: Recorder;
  readonly player?: Player;
  /** The microphones to offer in Settings (§5.3); none when left out. */
  readonly listInputs?: () => Promise<readonly InputDevice[]>;
  /** Why this page can't record at all (plain http from another host, §5.2); null when it can. */
  readonly cantRecord?: string | null;
  /** The desktop app: reaches a NAS server to sync with (§12). Absent where there's nothing to sync. */
  readonly syncRemote?: (url: string, token: string | null) => SyncRemote;
  /** Where whisper runs (§15): the desktop app or the NAS server. Absent in a plain browser. */
  readonly transcriber?: Transcriber | null;
}

/** Where a recording is saved: a memo folder, and the folder in it (`''` for Unfiled). */
type Target = { readonly library: Library; readonly folder: string };

function mimeOf(path: string): string {
  const { ext } = splitPath(path);
  return isAudioExtension(ext) ? MIME_BY_EXTENSION[ext] : 'application/octet-stream';
}

export class AppController {
  readonly version: string;
  readonly locale: string | undefined;
  readonly timeZone: string | undefined;
  readonly folders: FolderChooser | null;
  readonly recorder: Recorder;
  readonly player: Player;

  readonly settings: Signal<Settings>;
  readonly dialog = signal<DialogKind | null>(null);
  readonly notice = signal<Notice | null>(null);
  /** What the screen reader says next: every notice, and changes that have no notice. */
  readonly announcement = signal('');
  readonly folderPrompt = signal<FolderPrompt | null>(null);
  readonly library = signal<Library | null>(null);
  /** The selected memo's key. */
  readonly selected = signal<string | null>(null);
  /** The microphones Settings offers, read each time it opens. */
  readonly inputs = signal<readonly InputDevice[]>([]);
  /** Recordings whose save failed, kept until a save works (PRD §5.4). Never dropped. */
  readonly unsaved = signal<readonly Recording[]>([]);
  /** Recordings the app stopped before saving, found in the folder: the recovery dialog asks about them (§5.4). */
  readonly recovery: Recovery;
  /** Rename, delete, trash, conflicts and undo (§8 to §10, §13). */
  readonly edits: Edits;
  /** The folder shown, the search, and folder changes (§6.1, §11, §16). */
  readonly sidebar: Sidebar;
  /** Sync with a NAS server (§12), in the desktop app. */
  readonly sync: Syncing | null;
  /** Transcription (§15). */
  readonly transcribing: Transcribing;
  /** The clock, for "Today" and "Yesterday" in the list; moved by tick(). */
  readonly now: Signal<number>;

  readonly memos = computed<readonly Memo[]>(() => this.library.value?.memos.value ?? []);
  readonly transcripts = computed<ReadonlyMap<string, string>>(
    () => this.library.value?.transcripts.value ?? new Map<string, string>(),
  );
  readonly selectedMemo = computed(() => this.memos.value.find((m) => m.key === this.selected.value) ?? null);
  readonly recording = computed(() => this.recorder.state.value !== 'idle');
  /** Why New Recording is off, or null when it's on. */
  readonly recordBlocked = computed<string | null>(() => {
    if (this.#cantRecord) return this.#cantRecord;
    if (!this.library.value) return 'No memo folder is open.';
    return null;
  });

  readonly #storage: SettingsStorage;
  readonly #now: () => number;
  readonly #mic: MicAccess | null;
  readonly #cantRecord: string | null;
  readonly #listInputs: () => Promise<readonly InputDevice[]>;
  #clearNotice: (() => void) | null = null;
  /** Bumped on each selection, so a slow read for an older one doesn't load over a newer one. */
  #loading = 0;
  /** The stop and save under way, from stop() until the files are written or the recording is kept unsaved. */
  #stopping: Promise<void> | null = null;
  /** Where the recording in progress goes: the memo folder open when it started, and the sidebar's folder. */
  #target: Target | null = null;
  /** Every stop and save under way; closing waits for all of them. */
  readonly #pending = new Set<Promise<void>>();
  readonly #spools: Spools;

  constructor(options: ControllerOptions) {
    this.version = options.version;
    this.locale = options.locale;
    this.timeZone = options.timeZone;
    this.folders = options.folders ?? null;
    this.#storage = options.settings;
    this.#now = options.now ?? Date.now;
    this.#mic = options.mic ?? null;
    this.#listInputs = options.listInputs ?? (() => Promise.resolve([]));
    this.recorder = options.recorder ?? new Recorder();
    this.player = options.player ?? new Player();
    this.#cantRecord =
      options.cantRecord ?? (this.recorder.supported ? null : 'This browser can’t record audio.');
    this.settings = signal(options.settings.load());
    this.now = signal(this.#now());
    this.player.follow(this.settings.peek());
    // Settings saved in another window apply here too.
    options.settings.watch?.((s) => {
      this.settings.value = s;
      this.player.follow(s);
    });
    this.recorder.onForcedStop = (reason) => void this.stopRecording(reason);
    this.#spools = new Spools(
      () => this.#target?.library.store,
      (e) =>
        this.say(`Recording goes on, but isn’t kept safe against a crash: ${message(e)}`, { tone: 'error' }),
    );
    this.recorder.onChunk = (chunk, source) => this.#spools.add(chunk, source);
    this.recovery = new Recovery({
      library: () => this.library.peek(),
      ownSpools: () => this.#spools.ids(),
      now: () => this.#now(),
      timeZone: this.timeZone,
      say: (text, options) => this.say(text, options),
      select: (key) => this.select(key),
      track: (work) => this.#track(work),
    });
    this.edits = new Edits({
      library: () => this.library.peek(),
      now: () => this.#now(),
      timeZone: this.timeZone,
      say: (text, options) => this.say(text, options),
      selected: () => this.selected.peek(),
      select: (key) => this.select(key),
      durationMs: () => this.player.durationMs.peek(),
      limitPlayback: (range) => this.player.limit(range),
      track: (work) => this.#track(work),
    });
    this.sidebar = new Sidebar({
      library: () => this.library.peek(),
      memos: this.memos,
      transcripts: this.transcripts,
      now: () => this.#now(),
      say: (text, options) => this.say(text, options),
      selected: () => this.selected.peek(),
      select: (key) => this.select(key),
      record: (step) => this.edits.record(step),
      undo: () => void this.edits.undo(),
      track: (work) => this.#track(work),
    });
    const remote = options.syncRemote;
    this.sync = remote
      ? new Syncing({
          library: () => this.library.peek(),
          server: () => ({ url: this.settings.peek().syncServer, token: this.settings.peek().syncToken }),
          remote,
          now: () => this.#now(),
          timeZone: this.timeZone,
          say: (text, opts) => this.say(text, opts),
          refreshed: () => this.refresh(),
        })
      : null;
    this.transcribing = new Transcribing(
      {
        library: () => this.library.peek(),
        now: () => this.#now(),
        say: (text, opts) => this.say(text, opts),
        record: (step) => this.edits.record(step),
        undo: () => void this.edits.undo(),
        track: (work) => this.#track(work),
      },
      options.transcriber ?? null,
    );
  }

  // ── Settings ────────────────────────────────────────────────────────────

  update(patch: Partial<Settings>): void {
    const next = { ...this.settings.peek(), ...patch };
    this.settings.value = next;
    this.#storage.save(next);
  }

  setTheme(theme: Theme): void {
    this.update({ theme });
  }

  /** Settings → Microphone: null is the system default (§5.3). */
  chooseInput(id: string | null): void {
    const label = id ? (this.inputs.peek().find((d) => d.id === id)?.label ?? null) : null;
    this.update({ inputDevice: id, inputLabel: label });
  }

  // ── Dialogs ─────────────────────────────────────────────────────────────

  open(kind: DialogKind): void {
    this.dialog.value = kind;
  }

  /** Opens `kind`, or closes it when it's the one open (⌘K, ⌘/ and ⌘, toggle their own window). */
  toggle(kind: DialogKind): void {
    const next = this.dialog.peek() === kind ? null : kind;
    this.dialog.value = next;
    if (next === 'settings') void this.#listInputs().then((list) => (this.inputs.value = list));
    if (next === 'trash') void this.#track(this.edits.loadTrash());
  }

  close(): void {
    this.dialog.value = null;
  }

  /** A dialog is open, so plain keys and most commands wait. */
  blocked(): boolean {
    return (
      this.dialog.peek() !== null ||
      this.folderPrompt.peek() !== null ||
      this.recovery.leftover.peek() !== null ||
      this.edits.conflict.peek() !== null ||
      (this.sync?.asking.peek() ?? null) !== null ||
      this.edits.confirmForever.peek() !== null ||
      this.sidebar.confirmDelete.peek() !== null ||
      this.edits.trim.peek() !== null
    );
  }

  // ── The folder ──────────────────────────────────────────────────────────

  /** The folder has loaded. */
  attach(library: Library): void {
    this.player.unload();
    batch(() => {
      this.library.value = library;
      this.folderPrompt.value = null;
      this.selected.value = null;
    });
    void this.recovery.check(library);
    void this.edits.opened(library);
    this.sidebar.opened();
    this.transcribing.reset();
    this.sync?.restart();
  }

  /** ⌘O in the desktop app: another memo folder. */
  openFolder(): void {
    this.folders?.choose().catch((e: unknown) => this.#couldNotOpen(e));
  }

  /** The first-start offer's default: Documents/Voxlet. */
  useDefaultFolder(): void {
    this.folders?.useDefault().catch((e: unknown) => this.#couldNotOpen(e));
  }

  /**
   * Reads the folder again (PRD §3.4); the selection stays while its memo is still there. A memo's key can change
   * while its audio stays (an audio file on its own gains a metadata file): the selection and the player follow it.
   */
  async refresh(): Promise<void> {
    const library = this.library.peek();
    if (!library) return;
    const before = this.selected.peek();
    const audioPath = before ? library.find(before)?.audioPath : null;
    try {
      await library.refresh();
    } catch (e) {
      this.say(`Couldn’t read the memo folder: ${message(e)}`, { tone: 'error' });
      return;
    }
    const key = this.selected.peek();
    if (!key || library.find(key)) return;
    const same =
      key === before && audioPath ? library.memos.peek().find((m) => m.audioPath === audioPath) : undefined;
    if (!same) return this.select(null);
    this.player.rekey(key, same.key);
    this.selected.value = same.key;
  }

  #couldNotOpen(e: unknown): void {
    this.say(`Couldn’t open the folder: ${message(e)}`, { tone: 'error' });
  }

  // ── Recording (PRD §5) ──────────────────────────────────────────────────

  /** ⌘N: starts a recording, or stops and saves the one going. */
  async toggleRecording(): Promise<void> {
    const state = this.recorder.state.peek();
    if (state === 'recording' || state === 'paused') return this.stopRecording();
    if (state !== 'idle') return;
    const blocked = this.recordBlocked.peek();
    if (blocked) {
      this.say(blocked, { tone: 'error' });
      return;
    }
    const mic = this.#mic;
    if (mic && !(await mic.ask())) {
      this.say('Voxlet can’t use the microphone.', {
        tone: 'error',
        action: { label: 'Open Privacy Settings', run: () => mic.openSettings() },
      });
      return;
    }
    this.player.pause();
    const s = this.settings.peek();
    try {
      const library = this.library.peek();
      this.#target = library && { library, folder: this.sidebar.recordFolder() };
      const { usedDefault } = await this.recorder.start({
        deviceId: s.inputDevice,
        echoCancellation: s.echoCancellation,
        noiseSuppression: s.noiseSuppression,
        autoGain: s.autoGain,
      });
      if (usedDefault)
        this.say(`Using the default microphone; ${s.inputLabel ?? 'the chosen microphone'} isn’t connected.`);
      else this.announcement.value = 'Recording.';
    } catch (e) {
      this.say(e instanceof RecordingError ? e.message : `Couldn’t start recording: ${message(e)}`, {
        tone: 'error',
      });
    }
  }

  /** ⌘⇧P: pauses or resumes the recording. */
  togglePause(): void {
    const state = this.recorder.state.peek();
    if (state === 'recording') {
      this.recorder.pause();
      this.announcement.value = 'Recording paused.';
    } else if (state === 'paused') {
      this.recorder.resume();
      this.announcement.value = 'Recording.';
    }
  }

  /**
   * Stops and saves; `reason` says why when the user didn't stop it (§5.1, §5.4). While a stop is already under
   * way this waits for it, so a second ⌘N, Space or close never loses the first.
   */
  stopRecording(reason?: string): Promise<void> {
    const state = this.recorder.state.peek();
    if (state !== 'recording' && state !== 'paused') return this.#stopping ?? Promise.resolve();
    const stopping = this.#track(this.#stopAndSave(reason));
    this.#stopping = stopping;
    void stopping.then(() => {
      if (this.#stopping === stopping) this.#stopping = null;
    });
    return stopping;
  }

  /** The computer is going to sleep: stop and save what was captured (§5.4). */
  suspend(): Promise<void> {
    return this.stopRecording('Recording stopped: the computer went to sleep.');
  }

  /** Counts `work` as under way until it settles. It never rejects: failures become notices. */
  #track(work: Promise<void>): Promise<void> {
    this.#pending.add(work);
    void work.then(() => {
      this.#pending.delete(work);
      this.sync?.changed();
    });
    return work;
  }

  async #stopAndSave(reason?: string): Promise<void> {
    const target = this.#target;
    this.#target = null;
    let recording;
    try {
      recording = await this.recorder.stop();
    } catch (e) {
      this.say(message(e), { tone: 'error' });
      await this.#spools.drop(this.#spools.take());
      return;
    }
    const spool = this.#spools.take();
    if (!recording) {
      this.say('Recording too short.');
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
    const library = target?.library ?? this.library.peek();
    if (!library) {
      keep();
      this.#sayUnsaved('no memo folder is open');
      return false;
    }
    try {
      const key = await library.save(recording, {
        folder: target?.folder ?? '',
        ...(this.timeZone ? { timeZone: this.timeZone } : {}),
      });
      this.unsaved.value = this.unsaved.peek().filter((r) => r !== recording);
      await this.#spools.saved(recording);
      if (this.settings.peek().autoTranscribe) void this.transcribing.transcribe(key, true);
      if (library !== this.library.peek()) {
        this.say(`Saved into “${library.store.name}”.`);
        return true;
      }
      await this.select(key);
      const title = library.find(key)?.title ?? 'the recording';
      if (reason) this.say(reason, { sticky: true });
      else this.say(`Saved “${title}”.`);
      return true;
    } catch (e) {
      keep();
      this.#sayUnsaved(message(e));
      return false;
    }
  }

  #sayUnsaved(why: string): void {
    this.say(`The recording couldn’t be saved: ${why}`, {
      tone: 'error',
      action: { label: 'Try Again', run: () => void this.saveUnsaved() },
    });
  }

  /** Try Again: saves every recording kept after a failed save, oldest first. Waits for a save under way. */
  saveUnsaved(): Promise<void> {
    const before = [...this.#pending];
    return this.#track(
      (async () => {
        await Promise.all(before);
        for (const recording of this.unsaved.peek()) if (!(await this.#save(recording))) return;
      })(),
    );
  }

  /** True while closing would lose a recording: one is going, being saved, or kept after a failed save. */
  get unsafeToClose(): boolean {
    return this.recorder.state.peek() !== 'idle' || this.#pending.size > 0 || this.unsaved.peek().length > 0;
  }

  /** The unsaved recordings the last close warned about; closing again with the same ones throws them away. */
  #warnedOnClose: readonly Recording[] | null = null;

  /**
   * Closing the window (§5.4): stops and saves a recording in progress. True when the window may close: nothing is
   * left unsaved, or the user already closed once with the same recordings unsaved and was warned.
   */
  async prepareToClose(): Promise<boolean> {
    if (this.recording.peek()) await this.stopRecording();
    if (await this.whenSaved()) return true;
    const unsaved = this.unsaved.peek();
    if (this.#warnedOnClose === unsaved) return true;
    this.#warnedOnClose = unsaved;
    const what = unsaved.length === 1 ? 'A recording' : `${unsaved.length} recordings`;
    this.say(`${what} couldn’t be saved. Close again to throw away, or try again.`, {
      tone: 'error',
      action: { label: 'Try Again', run: () => void this.saveUnsaved() },
    });
    return false;
  }

  /** Waits for a stop or save under way; true when nothing recorded is left unsaved (closing may go on). */
  async whenSaved(): Promise<boolean> {
    while (this.#pending.size > 0) await Promise.all([...this.#pending]);
    return this.unsaved.peek().length === 0;
  }

  // ── The list and the player (PRD §6) ────────────────────────────────────

  /** Selects a memo and loads its audio, stopped at the start (§6.3). */
  async select(key: string | null): Promise<void> {
    const load = ++this.#loading;
    this.selected.value = key;
    const library = this.library.peek();
    const memo = key && library ? library.find(key) : undefined;
    if (!memo?.audioPath || this.player.current.peek() !== memo.key) this.player.unload();
    if (!memo || !library || !memo.audioPath) {
      if (memo && !memo.audioPath) this.say(`“${memo.title}” has no audio file.`, { tone: 'error' });
      return;
    }
    try {
      const bytes = await library.audio(memo);
      if (load !== this.#loading) return;
      this.player.load(memo.key, bytes, memo.meta?.mime ?? mimeOf(memo.audioPath), memo.durationMs);
    } catch (e) {
      if (load !== this.#loading) return;
      this.player.unload();
      this.say(`Couldn’t read “${memo.title}”: ${message(e)}`, { tone: 'error' });
    }
  }

  /** ↓ and ↑ in the list. */
  moveSelection(step: 1 | -1): void {
    const memos = this.sidebar.visible.peek();
    if (memos.length === 0) return;
    const at = memos.findIndex((m) => m.key === this.selected.peek());
    const next =
      at < 0 ? (step > 0 ? 0 : memos.length - 1) : Math.min(memos.length - 1, Math.max(0, at + step));
    if (next !== at) void this.select(memos[next]!.key);
  }

  /** Space: stops a recording, or plays and pauses the selected memo (the newest when none is). */
  async playPause(): Promise<void> {
    if (this.recording.peek()) return this.stopRecording();
    if (!this.player.current.peek()) {
      const key = this.selected.peek() ?? this.sidebar.visible.peek()[0]?.key ?? null;
      if (!key) return;
      await this.select(key);
    }
    await this.player.toggle();
  }

  skip(direction: 1 | -1): void {
    this.player.skip(direction * SKIP_MS);
  }

  /** `[` and `]`: the next speed down or up, kept for the next memo (§6.3). */
  changeSpeed(step: 1 | -1): void {
    const speed = stepSpeed(this.settings.peek().speed, step);
    this.update({ speed });
    this.player.setSpeed(speed);
    this.announcement.value = `Speed ${speed}×.`;
  }

  // ── Notices (PRD §13) ───────────────────────────────────────────────────

  /** Shows a notice in the status bar and reads it out. */
  say(text: string, options: Omit<Notice, 'text'> = {}): void {
    this.#clearNotice?.();
    this.#clearNotice = null;
    const notice: Notice = { text, ...options, sticky: options.sticky ?? options.tone === 'error' };
    batch(() => {
      this.notice.value = notice;
      this.announcement.value = text;
    });
    if (!notice.sticky)
      this.#clearNotice = after(notice.action ? NOTICE_ACTION_MS : NOTICE_MS, () => {
        if (this.notice.peek() === notice) this.notice.value = null;
      });
  }

  dismissNotice(): void {
    this.#clearNotice?.();
    this.#clearNotice = null;
    this.notice.value = null;
  }

  /** The clock ticked (every 30 s, and when the window comes back): "Today" may have moved on. */
  tick(): void {
    this.now.value = this.#now();
  }
}
