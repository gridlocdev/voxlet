/**
 * `voxlet` (PRD §20): the memo folder from the terminal, on the same engine and Library as the app, over the Node
 * folder store. Every change goes through the same version checks, trash and transcript order as the app.
 */
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  MIME_BY_EXTENSION,
  formatDuration,
  isAudioExtension,
  localStamp,
  matchesWords,
  readMetadata,
  searchWords,
  splitPath,
  stampOf,
  titleOfBase,
  type LocalStamp,
  type Memo,
  type TrashItem,
} from '@voxlet/core';
import { FolderStore, findWhisper, folderResult, transcribeAudio } from '@voxlet/node-files';
import { Library, MemoChanged, NativeStore, decodeText, type NativeFiles } from '@voxlet/ui';
import { audioDurationMs } from './audioInfo.ts';

/** Exit codes: 0 ok, 1 error, 2 bad usage, 3 conflict (the memo changed while the command ran). */
export const EXIT = { ok: 0, error: 1, usage: 2, conflict: 3 } as const;

export interface CliIo {
  out(text: string): void;
  err(text: string): void;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
  now(): Date;
  /** The zone for file names and dates; the system's when left out. */
  readonly timeZone?: string;
}

const USAGE = `Usage: voxlet <command> [options]

Commands:
  list [--folder <f>] [--json]               every memo: id, date, length, title, T when transcribed
  show <id|title> [--json]                   a memo's details and transcript
  rename <id|title> <new title>              renames its files too
  move <id|title> <folder>                   "" moves it out to Unfiled
  delete <id|title>                          to Recently Deleted (the folder's trash)
  recover <id|title>                         back out of Recently Deleted
  trim <id|title> --start <s> --end <s>      keeps the part between, WebM only; the old audio goes to the trash
  transcribe <id|title> | --all-untranscribed
                                             whisper.cpp: whisper-cli and ffmpeg on PATH, the model in VOXLET_WHISPER_MODEL
  import <file…> [--folder <f>]              copies audio in and writes its details
  search <words…> [--json]                   titles and transcripts; every word must match

Options:
  --dir <path>   the memo folder (or VOXLET_DIR)
  --json         machine-readable output
  -h, --help     this help
  -v, --version  the version

Exit codes: 0 ok, 1 error, 2 bad usage, 3 the memo changed elsewhere while the command ran.
`;

/** A problem the user can fix: the message, and the exit code. */
class CliError extends Error {
  readonly code: number;
  constructor(message: string, code: number = EXIT.error) {
    super(message);
    this.code = code;
  }
}

const usage = (message: string) => new CliError(message, EXIT.usage);

/** The folder store's calls as the Library's store takes them. */
function folderCalls(store: FolderStore): NativeFiles {
  return {
    list: (dir) => folderResult(() => store.list(dir)),
    read: (p) => folderResult(() => store.read(p)),
    write: (p, bytes, opts) => folderResult(() => store.write(p, bytes, opts)),
    move: (from, to) => folderResult(() => store.move(from, to)),
    remove: (p) => folderResult(() => store.remove(p)),
    makeDir: (p) => folderResult(() => store.makeDir(p)),
    removeDir: (p) => folderResult(() => store.removeDir(p)),
  };
}

interface Context {
  readonly io: CliIo;
  /** The memo folder on disk. */
  readonly root: string;
  readonly library: Library;
  readonly json: boolean;
  readonly folder: string | undefined;
  readonly options: Readonly<Record<string, string | boolean | undefined>>;
  readonly args: readonly string[];
}

const quoted = (memo: { readonly title: string }) => `“${memo.title}”`;

function line(io: CliIo, text = ''): void {
  io.out(`${text}\n`);
}

/** A memo named by its id, or by its title when no id matches (case blind; it must name one memo). */
function findMemo(library: Library, name: string | undefined): Memo {
  if (!name) throw usage('Name a memo by its id or title.');
  const memos = library.memos.peek();
  const byId = memos.find((m) => m.id === name || m.key === name);
  if (byId) return byId;
  const lower = name.toLowerCase();
  const byTitle = memos.filter((m) => m.title.toLowerCase() === lower);
  if (byTitle.length === 1) return byTitle[0]!;
  if (byTitle.length > 1)
    throw new CliError(
      `${byTitle.length} memos are called “${name}”; name one by its id: ${byTitle.map((m) => m.id ?? m.key).join(', ')}`,
    );
  throw new CliError(`No memo has the id or title “${name}”.`);
}

/** The memo's local date and time, as its file name shows it. */
function when(memo: Memo, timeZone: string | undefined): string {
  if (!memo.created) return '                ';
  const s = localStamp(new Date(memo.created), timeZone);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${s.year}-${pad(s.month)}-${pad(s.day)} ${pad(s.hour)}:${pad(s.minute)}`;
}

function listed(memo: Memo, transcripts: ReadonlyMap<string, string>) {
  return {
    id: memo.id,
    title: memo.title,
    folder: memo.folder,
    created: memo.created,
    durationMs: memo.durationMs,
    audio: memo.audioPath,
    status: memo.status,
    transcript: transcripts.has(memo.key),
  };
}

function printList(c: Context, memos: readonly Memo[]): void {
  const texts = c.library.transcripts.peek();
  if (c.json) {
    line(
      c.io,
      JSON.stringify(
        memos.map((m) => listed(m, texts)),
        null,
        2,
      ),
    );
    return;
  }
  for (const m of memos) {
    const length = m.durationMs > 0 ? formatDuration(m.durationMs) : '';
    const mark = texts.has(m.key) ? 'T' : ' ';
    const where = m.folder ? `  [${m.folder}]` : '';
    line(
      c.io,
      `${m.id ?? m.key}  ${when(m, c.io.timeZone)}  ${length.padStart(7)}  ${mark}  ${m.title}${where}`,
    );
  }
}

function inFolder(c: Context, memos: readonly Memo[]): readonly Memo[] {
  return c.folder === undefined ? memos : memos.filter((m) => m.folder === c.folder);
}

async function list(c: Context): Promise<void> {
  printList(c, inFolder(c, c.library.memos.peek()));
}

async function search(c: Context): Promise<void> {
  const words = searchWords(c.args.join(' '));
  if (words.length === 0) throw usage('Give some words to search for.');
  const texts = c.library.transcripts.peek();
  printList(
    c,
    inFolder(c, c.library.memos.peek()).filter((m) => matchesWords(words, m.title, texts.get(m.key) ?? '')),
  );
}

async function show(c: Context): Promise<void> {
  const memo = findMemo(c.library, c.args[0]);
  const text = c.library.transcripts.peek().get(memo.key) ?? null;
  if (c.json) {
    line(
      c.io,
      JSON.stringify({ ...listed(memo, c.library.transcripts.peek()), meta: memo.meta, text }, null, 2),
    );
    return;
  }
  line(c.io, memo.title);
  line(c.io, `id:       ${memo.id ?? '(none)'}`);
  line(c.io, `created:  ${when(memo, c.io.timeZone)}`);
  line(c.io, `length:   ${memo.durationMs > 0 ? formatDuration(memo.durationMs) : 'unknown'}`);
  line(c.io, `folder:   ${memo.folder || 'Unfiled'}`);
  line(c.io, `audio:    ${memo.audioPath ?? '(missing)'}`);
  if (memo.problem) line(c.io, `problem:  ${memo.problem}`);
  const info = memo.meta?.transcript;
  if (info && text !== null) {
    const note = info.beforeTrim ? ' (from before the trim)' : '';
    line(c.io, `transcript: ${info.engine} ${info.model}, ${info.language}${note}`);
    line(c.io);
    c.io.out(text.endsWith('\n') ? text : `${text}\n`);
  }
}

async function rename(c: Context): Promise<void> {
  const memo = findMemo(c.library, c.args[0]);
  const title = c.args.slice(1).join(' ').trim();
  if (!title) throw usage('Give the new title.');
  const key = await c.library.rename(memo, title, { now: c.io.now(), ...zone(c) });
  const now = c.library.find(key);
  line(c.io, `Renamed ${quoted(memo)} to ${quoted(now ?? { title })}.`);
}

async function move(c: Context): Promise<void> {
  const memo = findMemo(c.library, c.args[0]);
  const folder = c.args[1];
  if (folder === undefined) throw usage('Name the folder to move it to ("" for Unfiled).');
  await c.library.move(memo, folder, { now: c.io.now() });
  line(c.io, `Moved ${quoted(memo)} to ${folder ? `“${folder}”` : 'Unfiled'}.`);
}

async function remove(c: Context): Promise<void> {
  const memo = findMemo(c.library, c.args[0]);
  await c.library.trash(memo, c.io.now());
  line(c.io, `Moved ${quoted(memo)} to Recently Deleted.`);
}

/** A trashed memo's id, from the details file it took to the trash. */
async function trashedId(library: Library, item: TrashItem): Promise<string | null> {
  const metaPath = item.paths.find((p) => p.endsWith('.json') && p !== item.infoPath);
  if (!metaPath) return null;
  const read = readMetadata(decodeText((await library.store.read(metaPath)).bytes));
  return read.kind === 'ok' ? read.meta.id : null;
}

async function recover(c: Context): Promise<void> {
  const name = c.args[0];
  if (!name) throw usage('Name a deleted memo by its id or title.');
  const items = await c.library.trashed(c.io.now());
  let found: TrashItem | undefined;
  for (const item of items) if ((await trashedId(c.library, item)) === name) found = item;
  if (!found) {
    const lower = name.toLowerCase();
    const byTitle = items.filter(
      (i) => i.title.toLowerCase() === lower || i.trashBase.toLowerCase() === lower,
    );
    if (byTitle.length > 1)
      throw new CliError(`${byTitle.length} deleted memos are called “${name}”; name one by its id.`);
    found = byTitle[0];
  }
  if (!found) throw new CliError(`Recently Deleted has no memo with the id or title “${name}”.`);
  const key = await c.library.recover(found);
  line(c.io, `Recovered ${quoted(c.library.find(key) ?? found)}.`);
}

function seconds(c: Context, name: 'start' | 'end'): number {
  const raw = c.options[name];
  const value = typeof raw === 'string' ? Number(raw) : NaN;
  if (!Number.isFinite(value) || value < 0) throw usage(`--${name} takes seconds, like --${name} 12.5`);
  return Math.round(value * 1000);
}

async function trim(c: Context): Promise<void> {
  const memo = findMemo(c.library, c.args[0]);
  const start = seconds(c, 'start');
  const end = seconds(c, 'end');
  if (end <= start) throw usage('--end must come after --start.');
  if (memo.durationMs > 0 && end > memo.durationMs)
    throw usage(`--end is past the end of ${quoted(memo)} (${formatDuration(memo.durationMs)}).`);
  await c.library.trim(memo, start, end, { now: c.io.now(), ...zone(c) });
  const now = c.library.find(memo.key);
  line(
    c.io,
    `Trimmed ${quoted(memo)} to ${formatDuration(now?.durationMs ?? end - start)}; the old audio is in Recently Deleted.`,
  );
}

async function transcribe(c: Context): Promise<void> {
  const all = c.options['all-untranscribed'] === true;
  if (all === c.args.length > 0) throw usage('Name one memo, or pass --all-untranscribed.');
  const memos = all
    ? inFolder(c, c.library.memos.peek()).filter((m) => m.status === 'ok' && !m.meta?.transcript)
    : [findMemo(c.library, c.args[0])];
  const found = await findWhisper({}, c.io.env);
  if (!found.ok)
    throw new CliError(`Transcription needs ${found.missing.join(', ')}. See docs/guides/transcription.md.`);
  for (const memo of memos) {
    if (!memo.audioPath) throw new CliError(`${quoted(memo)} has no audio file.`);
    c.io.err(`Transcribing ${quoted(memo)}…\n`);
    const result = await transcribeAudio(path.join(c.root, memo.audioPath), found.tools);
    // Read again: the app may have renamed or moved it meanwhile.
    await c.library.refresh();
    const now = c.library.find(memo.key);
    if (!now) throw new CliError(`${quoted(memo)} is gone from the folder.`);
    const info = {
      engine: 'whisper.cpp',
      model: result.model,
      language: result.language,
      at: c.io.now().toISOString(),
    };
    await c.library.setTranscript(now, { text: result.text, info });
    line(c.io, `Transcribed ${quoted(now)}.`);
  }
  if (memos.length === 0) line(c.io, 'Every memo has a transcript.');
}

/** The instant a local date and time stands for in `timeZone`. */
function fromStamp(s: LocalStamp, timeZone: string | undefined): Date {
  const guess = Date.UTC(s.year, s.month - 1, s.day, s.hour, s.minute);
  const shown = localStamp(new Date(guess), timeZone);
  const offset = Date.UTC(shown.year, shown.month - 1, shown.day, shown.hour, shown.minute) - guess;
  return new Date(guess - offset);
}

async function importFiles(c: Context): Promise<void> {
  if (c.args.length === 0) throw usage('Name the audio files to import.');
  for (const file of c.args) {
    const full = path.resolve(c.io.cwd, file);
    const { base, ext } = splitPath(path.basename(full));
    if (!isAudioExtension(ext))
      throw new CliError(`“${file}” isn’t audio Voxlet keeps (WebM, M4A, Ogg, MP3 or WAV).`);
    const bytes = new Uint8Array(await readFile(full));
    const stamp = stampOf(base);
    const startedAt = stamp ? fromStamp(stamp, c.io.timeZone) : (await stat(full)).mtime;
    const key = await c.library.save(
      { bytes, mime: MIME_BY_EXTENSION[ext], startedAt, durationMs: audioDurationMs(bytes, ext), peaks: '' },
      { folder: c.folder ?? '', title: titleOfBase(base), ...zone(c) },
    );
    const memo = c.library.find(key);
    line(c.io, `Imported ${quoted(memo ?? { title: base })} (${memo?.id ?? key}).`);
  }
}

const zone = (c: Context) => (c.io.timeZone ? { timeZone: c.io.timeZone } : {});

const COMMANDS: Readonly<Record<string, (c: Context) => Promise<void>>> = {
  list,
  show,
  rename,
  move,
  delete: remove,
  recover,
  trim,
  transcribe,
  import: importFiles,
  search,
};

/** Runs one command line; returns the exit code. */
export async function run(argv: readonly string[], io: CliIo, version = '0.1.0'): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        dir: { type: 'string' },
        folder: { type: 'string' },
        json: { type: 'boolean' },
        start: { type: 'string' },
        end: { type: 'string' },
        'all-untranscribed': { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
      },
    });
  } catch (e) {
    io.err(`voxlet: ${e instanceof Error ? e.message : String(e)}\n\n${USAGE}`);
    return EXIT.usage;
  }
  const { values, positionals } = parsed;
  if (values.version) {
    line(io, version);
    return EXIT.ok;
  }
  const [name, ...args] = positionals;
  if (values.help || !name) {
    (values.help ? io.out : io.err)(USAGE);
    return values.help ? EXIT.ok : EXIT.usage;
  }
  const command = COMMANDS[name];
  if (!command) {
    io.err(`voxlet: there’s no “${name}” command.\n\n${USAGE}`);
    return EXIT.usage;
  }
  const dir = values.dir ?? io.env.VOXLET_DIR;
  if (!dir) {
    io.err('voxlet: name the memo folder with --dir <path> or VOXLET_DIR.\n');
    return EXIT.usage;
  }
  try {
    const root = path.resolve(io.cwd, dir);
    if (!(await stat(root).catch(() => null))?.isDirectory()) throw new CliError(`“${dir}” isn’t a folder.`);
    const store = new FolderStore(root);
    const library = new Library(new NativeStore(folderCalls(store), path.basename(root), root));
    await library.refresh();
    await command({
      io,
      root,
      library,
      json: values.json ?? false,
      folder: values.folder,
      options: values,
      args,
    });
    return EXIT.ok;
  } catch (e) {
    if (e instanceof MemoChanged) {
      io.err('voxlet: the memo changed somewhere else while this ran; nothing was written. Try again.\n');
      return EXIT.conflict;
    }
    io.err(`voxlet: ${e instanceof Error ? e.message : String(e)}\n`);
    return e instanceof CliError ? e.code : EXIT.error;
  }
}
