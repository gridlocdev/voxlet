/**
 * Folders (PRD §11): their names, and what moving a memo into one does to its files. Pure: the caller lists the
 * folder and carries the plan out.
 */
import type { Memo } from './library.ts';
import { writeMetadata, type MemoMetadata } from './metadata.ts';
import { splitPath, titleForName } from './names.ts';

/** The name New Folder starts with. */
export const DEFAULT_FOLDER = 'New Folder';

/** A folder name as typed, made safe for the disk; null when nothing is left. */
export function folderName(typed: string): string | null {
  const trimmed = typed.trim().replace(/\s+/g, ' ');
  if (!trimmed) return null;
  // A leading dot would hide the folder (§3.1), so it goes.
  const safe = titleForName(trimmed).replace(/^\.+/, '').trim();
  return safe || null;
}

/** `name`, or `name 2`, `name 3`… when a folder in `taken` has it, whatever the case. */
export function freeFolderName(name: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((t) => t.toLowerCase()));
  if (!used.has(name.toLowerCase())) return name;
  for (let n = 2; ; n++) {
    const next = `${name} ${n}`;
    if (!used.has(next.toLowerCase())) return next;
  }
}

export interface FileMove {
  readonly from: string;
  readonly to: string;
}

/** What moving a memo into another folder does (§11): its files, in order, then its metadata. */
export interface MovePlan {
  /** The audio first, then the transcript. */
  readonly moves: readonly FileMove[];
  readonly metaPath: string;
  readonly metaText: string;
  readonly meta: MemoMetadata;
}

const join = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);
const nameIn = (folder: string, path: string, base: string) => {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return join(folder, dot > 0 ? `${base}${name.slice(dot)}` : base);
};

/**
 * The plan for moving `memo` into `folder` (`''` for Unfiled), or null when it's there already. The base name
 * stays, with ` 2`, ` 3`… when `taken` (lower-cased bases in that folder) has it.
 */
export function planMove(memo: Memo, folder: string, taken: ReadonlySet<string>, now: Date): MovePlan | null {
  if (!memo.meta || !memo.metaPath || !memo.audioPath || memo.folder === folder) return null;
  const old = splitPath(memo.metaPath).base;
  let base = old;
  for (let n = 2; taken.has(base.toLowerCase()); n++) base = `${old} ${n}`;
  const moves: FileMove[] = [{ from: memo.audioPath, to: nameIn(folder, memo.audioPath, base) }];
  if (memo.transcriptPath)
    moves.push({ from: memo.transcriptPath, to: nameIn(folder, memo.transcriptPath, base) });
  const audio = moves[0]!.to;
  const meta: MemoMetadata = {
    ...memo.meta,
    audio: audio.slice(audio.lastIndexOf('/') + 1),
    modified: now.toISOString(),
  };
  return { moves, metaPath: nameIn(folder, memo.metaPath, base), metaText: writeMetadata(meta), meta };
}
