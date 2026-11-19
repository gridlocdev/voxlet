/**
 * Planning changes to a memo's files (PRD §8, §9): renaming, the trash's layout, and mending a rename a crash
 * cut short. Pure: the caller lists the folder, reads the files and carries the plan out.
 */
import type { Memo } from './library.ts';
import { PRIVATE_DIR } from './library.ts';
import { readMetadata, writeMetadata, type MemoMetadata } from './metadata.ts';
import {
  baseNameFor,
  cleanTitle,
  splitPath,
  stampOf,
  stampText,
  titleForName,
  titleOfBase,
  type LocalStamp,
} from './names.ts';

export const TRASH_DIR = `${PRIVATE_DIR}/trash`;
/** Trashed memos older than this are removed on start (§9). */
export const TRASH_DAYS = 30;
const DELETED = '.deleted';
/** `2026-11-19 1432`: the date and time a base name starts with. */
const STAMP_LENGTH = 15;

const join = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);
/** The extension as written, case kept (splitPath lower-cases it). */
const extOf = (path: string) => {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1) : '';
};
/** `path` with the base name `base`, in the same folder with the same extension. */
const rename = (path: string, base: string) => {
  const ext = extOf(path);
  return join(splitPath(path).folder, ext ? `${base}.${ext}` : base);
};
const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);

export interface Move {
  readonly from: string;
  readonly to: string;
}

/** What renaming a memo does to its files, in order (§8.2). */
export interface RenamePlan {
  readonly title: string;
  /** The audio first, then the transcript. Empty when the file names stay. */
  readonly moves: readonly Move[];
  /** Where the metadata goes, and what it says. */
  readonly metaPath: string;
  readonly metaText: string;
  readonly meta: MemoMetadata;
}

/**
 * The plan for giving `memo` the title `typed`, or null when there's nothing to do (empty, or the same title).
 * `taken`: lower-cased base names in the memo's folder. `localStamp` gives the date and time for a base name that
 * has none.
 */
export function planRename(
  memo: Memo,
  typed: string,
  taken: ReadonlySet<string>,
  now: Date,
  localStamp: (d: Date) => LocalStamp,
): RenamePlan | null {
  const title = cleanTitle(typed);
  if (!memo.meta || !memo.metaPath || !memo.audioPath || !title || title === memo.title) return null;
  const old = splitPath(memo.metaPath).base;
  const stamp = stampOf(old) ?? localStamp(new Date(memo.created));
  const first = `${stampText(stamp)} ${titleForName(title)}`;
  // A name that differs only in case is the same file on most disks: keep the old one.
  const others = new Set([...taken].filter((b) => b !== old.toLowerCase()));
  const base = first.toLowerCase() === old.toLowerCase() ? old : baseNameFor(stamp, title, others);
  const moves: Move[] = [];
  if (base !== old) {
    moves.push({ from: memo.audioPath, to: rename(memo.audioPath, base) });
    if (memo.transcriptPath) moves.push({ from: memo.transcriptPath, to: rename(memo.transcriptPath, base) });
  }
  const meta: MemoMetadata = {
    ...memo.meta,
    title,
    audio: nameOf(rename(memo.audioPath, base)),
    modified: now.toISOString(),
  };
  return { title, moves, metaPath: rename(memo.metaPath, base), metaText: writeMetadata(meta), meta };
}

/** What `deleted.json` beside a trashed memo says (§9). */
export interface TrashInfo {
  /** The folder it was in: `''` for Unfiled. */
  readonly folder: string;
  /** Its base name there. */
  readonly base: string;
  /** ISO 8601, UTC. */
  readonly deletedAt: string;
}

/** A trashed memo: its files in the trash share `trashBase`. */
export interface TrashItem extends TrashInfo {
  readonly trashBase: string;
  readonly title: string;
  /** Its files in the trash, the `.deleted.json` last. */
  readonly paths: readonly string[];
  readonly infoPath: string;
}

/** The trash base for a memo: its own base, or `<base> (2)`… when the trash has that already. */
export function trashBaseFor(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; ; n++) {
    const next = `${base} (${n})`;
    if (!taken.has(next.toLowerCase())) return next;
  }
}

/** Lower-cased trash bases in use, from the trash's file names. */
export function trashBases(names: readonly string[]): Set<string> {
  return new Set(names.map((n) => trashBaseOf(n).toLowerCase()));
}

function trashBaseOf(name: string): string {
  const { base } = splitPath(name);
  return base.endsWith(DELETED) ? base.slice(0, -DELETED.length) : base;
}

export const trashInfoName = (trashBase: string): string => `${trashBase}${DELETED}.json`;

export function writeTrashInfo(info: TrashInfo): string {
  return `${JSON.stringify(info, null, 2)}\n`;
}

/**
 * The trashed memos, newest first. `texts` holds the text of each `.deleted.json` and memo `.json` in the trash.
 * A group with no readable `.deleted.json` (a crash cut the delete short) counts as deleted from Unfiled now.
 */
export function readTrash(
  names: readonly string[],
  texts: ReadonlyMap<string, string>,
  now: Date,
): TrashItem[] {
  const groups = new Map<string, string[]>();
  for (const name of names) {
    const base = trashBaseOf(name);
    groups.set(base, [...(groups.get(base) ?? []), name]);
  }
  const items: TrashItem[] = [];
  for (const [trashBase, files] of groups) {
    const infoName = trashInfoName(trashBase);
    const info = readTrashInfo(texts.get(join(TRASH_DIR, infoName)), trashBase, now);
    const metaText = texts.get(join(TRASH_DIR, `${trashBase}.json`));
    const meta = metaText === undefined ? null : readMetadata(metaText);
    const title = meta?.kind === 'ok' ? meta.meta.title : titleOfBase(info.base);
    const paths = files
      .filter((n) => n !== infoName)
      .sort()
      .map((n) => join(TRASH_DIR, n));
    if (paths.length === 0) continue;
    items.push({ ...info, trashBase, title, paths, infoPath: join(TRASH_DIR, infoName) });
  }
  return items.sort(
    (a, b) => b.deletedAt.localeCompare(a.deletedAt) || a.trashBase.localeCompare(b.trashBase),
  );
}

/** What a `.deleted.json` says; a missing or unreadable one counts as deleted from Unfiled now. */
function readTrashInfo(text: string | undefined, trashBase: string, now: Date): TrashInfo {
  const fallback: TrashInfo = { folder: '', base: trashBase, deletedAt: now.toISOString() };
  const o = parseObject(text);
  if (!o) return fallback;
  return {
    folder: typeof o['folder'] === 'string' ? o['folder'] : '',
    base: typeof o['base'] === 'string' && o['base'] ? o['base'] : trashBase,
    deletedAt: typeof o['deletedAt'] === 'string' ? o['deletedAt'] : fallback.deletedAt,
  };
}

function parseObject(text: string | undefined): Record<string, unknown> | null {
  if (text === undefined) return null;
  try {
    const o: unknown = JSON.parse(text);
    return o && typeof o === 'object' ? (o as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Trashed memos deleted more than TRASH_DAYS before `now`. */
export function expiredTrash(items: readonly TrashItem[], now: Date): TrashItem[] {
  const cutoff = now.getTime() - TRASH_DAYS * 24 * 60 * 60 * 1000;
  return items.filter((i) => Date.parse(i.deletedAt) < cutoff);
}

/** A rename a crash cut short (§8.2): metadata naming a missing audio file, and the one audio file it must mean. */
export interface Mend {
  readonly memo: Memo;
  /** The audio file it now points at. */
  readonly audioPath: string;
  readonly moves: readonly Move[];
  readonly metaPath: string;
  readonly metaText: string;
}

/**
 * Mends for every memo whose metadata names a missing audio file, when exactly one unclaimed audio file in the
 * same folder has the same date-time prefix. The metadata and transcript take the audio's base name.
 */
export function planMends(memos: readonly Memo[]): Mend[] {
  const orphans = memos.filter((m) => m.status === 'no-metadata' && m.audioPath);
  const lost = memos.filter((m) => m.status === 'audio-missing' && m.meta && m.metaPath);
  const mends: Mend[] = [];
  for (const memo of lost) {
    const prefixOf = (path: string) => splitPath(path).base.slice(0, STAMP_LENGTH);
    const prefix = prefixOf(memo.metaPath!);
    if (!stampOf(prefix)) continue;
    const same = (m: Memo, path: string) => m.folder === memo.folder && prefixOf(path) === prefix;
    const matches = orphans.filter((o) => same(o, o.audioPath!));
    // Two lost memos that could claim the same file: leave both for the user.
    if (matches.length !== 1 || lost.filter((l) => same(l, l.metaPath!)).length > 1) continue;
    const audioPath = matches[0]!.audioPath!;
    const { base } = splitPath(audioPath);
    const moves: Move[] = [];
    if (memo.transcriptPath) moves.push({ from: memo.transcriptPath, to: rename(memo.transcriptPath, base) });
    const meta = { ...memo.meta!, audio: nameOf(audioPath) };
    mends.push({
      memo,
      audioPath,
      moves,
      metaPath: rename(memo.metaPath!, base),
      metaText: writeMetadata(meta),
    });
  }
  return mends;
}
