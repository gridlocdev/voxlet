/**
 * Memo file names (PRD §3.1): `<YYYY-MM-DD HHmm> <title>` plus `.webm`, `.json` and `.txt`.
 */

/** The longest title part of a base name, in characters. */
export const MAX_TITLE_IN_NAME = 80;
/**
 * The longest title part of a base name in UTF-8 bytes. File systems cap a name at 255 bytes, and the date, a
 * number, a trash suffix like ` (before trim 2026-11-19-150000) (2)` and the extension take up to about 70.
 */
export const MAX_TITLE_BYTES_IN_NAME = 150;
/** The longest title a memo may have (§8.1). */
export const MAX_TITLE = 200;
export const DEFAULT_TITLE = 'New Recording';

export const AUDIO_EXTENSIONS = ['webm', 'm4a', 'ogg', 'mp3', 'wav'] as const;
export type AudioExtension = (typeof AUDIO_EXTENSIONS)[number];

/** Characters no file system takes in a name. Control characters are replaced too (`isControl`). */
const UNSAFE = /[/\\:*?"<>|]/g;
const isControl = (ch: string) => {
  const code = ch.codePointAt(0)!;
  return code < 0x20 || code === 0x7f;
};
const STAMP = /^(\d{4})-(\d{2})-(\d{2}) (\d{2})(\d{2})(?: |$)/;

/** Local wall-clock parts of an instant: the engine takes them from the caller, never from `Date` in local time. */
export interface LocalStamp {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/** `2026-11-19 1432`. */
export function stampText(s: LocalStamp): string {
  return `${pad(s.year, 4)}-${pad(s.month)}-${pad(s.day)} ${pad(s.hour)}${pad(s.minute)}`;
}

/** A code point's length in UTF-8 (the engine has no `TextEncoder`). */
const utf8Bytes = (ch: string) => {
  const code = ch.codePointAt(0)!;
  return code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
};

/**
 * A title made safe for a file name: unsafe characters become `-`, cut to 80 characters and 150 UTF-8 bytes (in
 * the decomposed form macOS may store, where an accent is a character of its own), no trailing dots.
 */
export function titleForName(title: string): string {
  let bytes = 0;
  const kept: string[] = [];
  for (const ch of [...cleanTitle(title).replace(UNSAFE, '-')].slice(0, MAX_TITLE_IN_NAME)) {
    const safe = isControl(ch) ? '-' : ch;
    bytes += [...safe.normalize('NFD')].reduce((n, c) => n + utf8Bytes(c), 0);
    if (bytes > MAX_TITLE_BYTES_IN_NAME) break;
    kept.push(safe);
  }
  return kept.join('').replace(/[. ]+$/, '') || DEFAULT_TITLE;
}

/**
 * How names are compared: the disks Voxlet writes to treat names that differ only in case or in Unicode form
 * (an accent typed as one character or two) as the same file (§3.1).
 */
export const nameKey = (name: string): string => name.normalize('NFC').toLowerCase();

/** A title as typed, trimmed and cut to 200 characters; empty when nothing is left. */
export function cleanTitle(title: string): string {
  return [...title.trim().replace(/\s+/g, ' ')].slice(0, MAX_TITLE).join('').trim();
}

/** The base name for a memo, with ` 2`, ` 3`… when `taken` (bases in the folder, as `nameKey`s) has it. */
export function baseNameFor(stamp: LocalStamp, title: string, taken: ReadonlySet<string>): string {
  const first = `${stampText(stamp)} ${titleForName(title)}`;
  if (!taken.has(nameKey(first))) return first;
  for (let n = 2; ; n++) {
    const next = `${first} ${n}`;
    if (!taken.has(nameKey(next))) return next;
  }
}

/** `New Recording`, or `New Recording N` with the lowest N not in use (§3.1). */
export function newTitle(titles: Iterable<string>): string {
  const used = new Set([...titles].map(nameKey));
  if (!used.has(nameKey(DEFAULT_TITLE))) return DEFAULT_TITLE;
  for (let n = 2; ; n++) {
    const t = `${DEFAULT_TITLE} ${n}`;
    if (!used.has(nameKey(t))) return t;
  }
}

/** The leading date and time of a base name, or null when it doesn't start with one. */
export function stampOf(base: string): LocalStamp | null {
  const m = STAMP.exec(base);
  if (!m) return null;
  const [year, month, day, hour, minute] = m.slice(1, 6).map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ];
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  return { year, month, day, hour, minute };
}

/** The title a base name carries: what follows the date and time, or the whole name without one (§3.4). */
export function titleOfBase(base: string): string {
  const m = STAMP.exec(base);
  const rest = m ? base.slice(m[0].length) : base;
  return cleanTitle(rest) || DEFAULT_TITLE;
}

/** Splits `a/b/name.ext` into its folder, base and lower-case extension. */
export function splitPath(path: string): { folder: string; base: string; ext: string } {
  const slash = path.lastIndexOf('/');
  const folder = slash < 0 ? '' : path.slice(0, slash);
  const name = path.slice(slash + 1);
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return { folder, base: name, ext: '' };
  return { folder, base: name.slice(0, dot), ext: name.slice(dot + 1).toLowerCase() };
}

export function isAudioExtension(ext: string): ext is AudioExtension {
  return (AUDIO_EXTENSIONS as readonly string[]).includes(ext);
}

export const MIME_BY_EXTENSION: Readonly<Record<AudioExtension, string>> = {
  webm: 'audio/webm',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
};

/** The file extension for a recording's MIME type (§4): WebM, or `.m4a` for an MP4 recorded by an older Voxlet in Safari. */
export function extensionForMime(mime: string): AudioExtension {
  const type = mime.split(';')[0]!.trim().toLowerCase();
  if (type === 'audio/mp4' || type === 'audio/aac' || type === 'audio/x-m4a') return 'm4a';
  if (type === 'audio/ogg') return 'ogg';
  if (type === 'audio/mpeg') return 'mp3';
  if (type === 'audio/wav' || type === 'audio/wave') return 'wav';
  return 'webm';
}
