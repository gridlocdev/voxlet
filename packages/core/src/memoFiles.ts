/**
 * A new memo's files (PRD §3.1, §3.2): what to write, and where, for a finished recording. The app, the server
 * and the CLI's import all make memos through this.
 */
import { newMemoId, writeMetadata, type MemoMetadata, type RecordingSource } from './metadata.ts';
import { baseNameFor, extensionForMime, nameKey, type LocalStamp } from './names.ts';

export interface NewMemo {
  readonly startedAt: Date;
  /** The start time's local wall-clock parts, for the file name. */
  readonly stamp: LocalStamp;
  readonly title: string;
  readonly mime: string;
  readonly durationMs: number;
  readonly peaks: string;
  /** What it was recorded from (§5.5); left out for audio that wasn't recorded here (an import). */
  readonly source?: RecordingSource;
  /** 0 to 0xffffff, for the id. */
  readonly random: number;
  /** `''` for Unfiled. */
  readonly folder: string;
}

export interface NewMemoFiles {
  readonly meta: MemoMetadata;
  readonly audioPath: string;
  readonly metaPath: string;
  readonly metaText: string;
}

/** The files for a new memo, its base name clear of `taken` (lower-cased bases already in the folder). */
export function newMemoFiles(m: NewMemo, taken: ReadonlySet<string>): NewMemoFiles {
  const base = baseNameFor(m.stamp, m.title, taken);
  const audio = `${base}.${extensionForMime(m.mime)}`;
  const at = m.startedAt.toISOString();
  const meta: MemoMetadata = {
    id: newMemoId(m.startedAt, m.random),
    title: m.title,
    created: at,
    durationMs: Math.round(m.durationMs),
    audio,
    mime: m.mime,
    peaks: m.peaks,
    ...(m.source ? { source: m.source } : {}),
    transcript: null,
    modified: at,
    extra: {},
  };
  const dir = m.folder ? `${m.folder}/` : '';
  return { meta, audioPath: `${dir}${audio}`, metaPath: `${dir}${base}.json`, metaText: writeMetadata(meta) };
}

/** Base names (as `nameKey`s) in use in `folder`, from the folder's file paths. */
export function takenBases(paths: readonly string[], folder: string): Set<string> {
  const out = new Set<string>();
  for (const p of paths) {
    const slash = p.lastIndexOf('/');
    if ((slash < 0 ? '' : p.slice(0, slash)) !== folder) continue;
    const name = p.slice(slash + 1);
    const dot = name.lastIndexOf('.');
    out.add(nameKey(dot > 0 ? name.slice(0, dot) : name));
  }
  return out;
}
