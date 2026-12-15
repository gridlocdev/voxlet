/**
 * Turning a folder's files into memos (PRD §3.1, §3.4): which audio, metadata and transcript files belong
 * together, and what the list shows for each. Pure: the caller lists the folder and reads the metadata files.
 */
import { readMetadata, type MemoMetadata, type MetadataRead } from './metadata.ts';
import { isAudioExtension, splitPath, stampOf, titleOfBase } from './names.ts';

/** The folder Voxlet keeps its own files in (§3.1). */
export const PRIVATE_DIR = '.voxlet';

export type MemoStatus =
  /** Metadata and audio both there. */
  | 'ok'
  /** Audio with no metadata yet: adopted on the next scan (§3.4). */
  | 'no-metadata'
  /** Metadata whose audio file is gone. */
  | 'audio-missing'
  /** Metadata Voxlet can't read; never written (§3.2). */
  | 'unreadable'
  /** Metadata from a newer Voxlet; never written. */
  | 'newer';

export interface Memo {
  /** Stable for the list: the memo's id, or its metadata or audio path when it has none. */
  readonly key: string;
  readonly id: string | null;
  /** `''` for the root (Unfiled), else the subfolder's name. */
  readonly folder: string;
  readonly title: string;
  /** ISO 8601, UTC; empty when nothing tells. */
  readonly created: string;
  readonly durationMs: number;
  readonly audioPath: string | null;
  readonly metaPath: string | null;
  readonly transcriptPath: string | null;
  readonly status: MemoStatus;
  /** Why it's greyed out (§3.2), for `unreadable` and `newer`. */
  readonly problem: string | null;
  readonly meta: MemoMetadata | null;
}

/** A file in the folder, as the store lists it. */
export interface FolderFile {
  readonly path: string;
  /** Milliseconds since the epoch; 0 when unknown. */
  readonly modified: number;
}

/** True for paths the memo list looks at: the root and one level of subfolders, nothing hidden. */
export function isMemoPath(path: string): boolean {
  const parts = path.split('/');
  if (parts.length > 2) return false;
  return parts.every((p) => p.length > 0 && !p.startsWith('.'));
}

/** Metadata files to read: every `.json` in the memo folders. */
export function metadataPaths(files: readonly FolderFile[]): string[] {
  return files.map((f) => f.path).filter((p) => isMemoPath(p) && splitPath(p).ext === 'json');
}

/**
 * The memos in `files`, newest first. `metadata` holds each metadata file's text (a missing entry: it couldn't be
 * read). Each metadata file claims the audio it names; audio nobody claims is a memo of its own (`no-metadata`).
 * Keys are unique and each audio file has one owner, even when a metadata file was copied: two memos sharing one
 * audio file would rename or delete each other's audio.
 */
/**
 * Finds a listed path by a name written down elsewhere. Some folders list names with their accents in the other
 * Unicode form (Safari's storage, some network shares), so a path not there as written is looked up in either form.
 */
function pathFinder(byPath: ReadonlyMap<string, FolderFile>): (path: string) => string | null {
  const forms = new Map([...byPath.keys()].map((p) => [p.normalize('NFC'), p]));
  return (path) => (byPath.has(path) ? path : (forms.get(path.normalize('NFC')) ?? null));
}

/**
 * Which metadata file owns each audio file named by more than one: the one with the audio's own name, else the
 * first by path.
 */
function audioOwners(
  byPath: ReadonlyMap<string, FolderFile>,
  metadata: ReadonlyMap<string, string>,
  find: (path: string) => string | null,
): Map<string, string> {
  const owners = new Map<string, string>();
  for (const path of [...byPath.keys()].sort()) {
    const { folder, base, ext } = splitPath(path);
    const text = metadata.get(path);
    if (ext !== 'json' || text === undefined) continue;
    const read = readMetadata(text);
    if (read.kind !== 'ok') continue;
    const named = join(folder, read.meta.audio);
    const audio = find(named) ?? named;
    const current = owners.get(audio);
    const own = splitPath(audio).base === base;
    if (current === undefined || (own && splitPath(current).base !== base)) owners.set(audio, path);
  }
  return owners;
}

export function buildMemos(files: readonly FolderFile[], metadata: ReadonlyMap<string, string>): Memo[] {
  const byPath = new Map(files.filter((f) => isMemoPath(f.path)).map((f) => [f.path, f]));
  const claimed = new Set<string>();
  const keys = new Set<string>();
  const memos: Memo[] = [];
  const find = pathFinder(byPath);
  const owners = audioOwners(byPath, metadata, find);
  // Owners first, so a memo keeps its id and a copy of its metadata takes its path as its key.
  const owning = new Set(owners.values());
  const order = [...byPath.keys()].sort((a, b) => Number(!owning.has(a)) - Number(!owning.has(b)));
  for (const path of order) {
    const { folder, base, ext } = splitPath(path);
    if (ext !== 'json') continue;
    const text = metadata.get(path);
    const read: MetadataRead =
      text === undefined ? { kind: 'corrupt', reason: 'Couldn’t read the file.' } : readMetadata(text);
    const transcript = join(folder, `${base}.txt`);
    const transcriptPath = byPath.has(transcript) ? transcript : null;
    if (read.kind !== 'ok') {
      const sibling = siblingAudio(byPath, folder, base);
      const audio = sibling && !owners.has(sibling) ? sibling : null;
      if (audio) claimed.add(audio);
      memos.push({
        key: path,
        id: null,
        folder,
        title: titleOfBase(base),
        created: createdFromName(base, byPath.get(path)?.modified ?? 0),
        durationMs: 0,
        audioPath: audio,
        metaPath: path,
        transcriptPath,
        status: read.kind === 'newer' ? 'newer' : 'unreadable',
        problem:
          read.kind === 'newer'
            ? `Made by a newer Voxlet (format ${read.version}).`
            : `Can’t read ${base}.json: ${read.reason}`,
        meta: null,
      });
      continue;
    }
    const meta = read.meta;
    const audio = find(join(folder, meta.audio));
    const has = audio !== null && owners.get(audio) === path;
    if (has) claimed.add(audio);
    const key = keys.has(meta.id) ? path : meta.id;
    keys.add(key);
    memos.push({
      key,
      id: meta.id,
      folder,
      title: meta.title,
      created: meta.created,
      durationMs: meta.durationMs,
      audioPath: has ? audio : null,
      metaPath: path,
      transcriptPath,
      status: has ? 'ok' : 'audio-missing',
      problem: has ? null : audio ? 'Its audio belongs to another memo' : 'Audio missing',
      meta,
    });
  }
  for (const [path, f] of byPath) {
    const { folder, base, ext } = splitPath(path);
    if (!isAudioExtension(ext) || claimed.has(path)) continue;
    memos.push({
      key: path,
      id: null,
      folder,
      title: titleOfBase(base),
      created: createdFromName(base, f.modified),
      durationMs: 0,
      audioPath: path,
      metaPath: null,
      transcriptPath: null,
      status: 'no-metadata',
      problem: null,
      meta: null,
    });
  }
  return sortMemos(memos);
}

/** Newest first; ties by title, then key, so the order is stable. */
export function sortMemos(memos: readonly Memo[]): Memo[] {
  return [...memos].sort(
    (a, b) =>
      b.created.localeCompare(a.created) || a.title.localeCompare(b.title) || a.key.localeCompare(b.key),
  );
}

/** The folders memos can live in (§3.1): one level of subfolders, nothing hidden. */
export function memoFolders(dirs: readonly string[]): string[] {
  return dirs.filter((d) => isMemoPath(d) && !d.includes('/')).sort((a, b) => a.localeCompare(b));
}

const join = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);

function siblingAudio(byPath: ReadonlyMap<string, FolderFile>, folder: string, base: string): string | null {
  for (const ext of ['webm', 'm4a', 'ogg', 'mp3', 'wav']) {
    const p = join(folder, `${base}.${ext}`);
    if (byPath.has(p)) return p;
  }
  return null;
}

/**
 * A sort time for a memo without readable metadata: the date and time in its name (local wall time, read as
 * UTC, so it can be off by the zone's offset until adoption writes the real time, §3.4), else the file's
 * modified time.
 */
function createdFromName(base: string, modified: number): string {
  const s = stampOf(base);
  if (s) return new Date(Date.UTC(s.year, s.month - 1, s.day, s.hour, s.minute)).toISOString();
  return modified > 0 ? new Date(modified).toISOString() : '';
}
