/**
 * Changing a memo's files through the store (PRD §8, §9, §10): rename, trash, recover, delete for good, and
 * mending a rename a crash cut short. Each change runs as steps that undo themselves, newest first, when a later
 * one fails, so a failure leaves the memo as it was.
 */
import {
  TRASH_DIR,
  beforeTrimBase,
  trimPeaks,
  trimWebm,
  expiredTrash,
  localStamp,
  planMends,
  planRename,
  readMetadata,
  readTrash,
  splitPath,
  takenBases,
  trashBaseFor,
  trashBases,
  trashInfoName,
  writeMetadata,
  writeTrashInfo,
  type Memo,
  type MemoMetadata,
  type TrashInfo,
  type TrashItem,
} from '@voxlet/core';
import { NotFoundError, decodeText, encodeText, joinPath, type MemoStore } from '../platform/store.ts';

/** One file step and how to take it back. */
export interface Step {
  readonly run: () => Promise<unknown>;
  readonly undo: () => Promise<unknown>;
}

/** Runs `steps` in order; when one fails, undoes the ones done, newest first, and throws the failure. */
export async function inOrder(steps: readonly Step[]): Promise<void> {
  const done: Step[] = [];
  try {
    for (const step of steps) {
      await step.run();
      done.push(step);
    }
  } catch (e) {
    for (const step of done.reverse()) {
      try {
        await step.undo();
      } catch (err) {
        console.warn('Couldn’t take back a step of a failed change:', err);
      }
    }
    throw e;
  }
}

export const moveStep = (store: MemoStore, from: string, to: string): Step => ({
  run: () => store.move(from, to),
  undo: () => store.move(to, from),
});

/** What differs between two versions of a memo's metadata, in words for the conflict dialog (§10). */
export function differences(mine: MemoMetadata, theirs: MemoMetadata | null): string[] {
  if (!theirs) return ['it was deleted'];
  const out: string[] = [];
  if (mine.title !== theirs.title) out.push('title');
  if (mine.audio !== theirs.audio || mine.durationMs !== theirs.durationMs) out.push('audio');
  if (JSON.stringify(mine.transcript) !== JSON.stringify(theirs.transcript)) out.push('transcript');
  return out.length > 0 ? out : ['details'];
}

/** The memo's metadata changed or went since the folder was read (§10): nothing was written. */
export class MemoChanged extends Error {
  readonly memo: Memo;
  /** What is on disk now; null when the metadata is gone. */
  readonly theirs: MemoMetadata | null;

  constructor(memo: Memo, theirs: MemoMetadata | null) {
    super(`“${memo.title}” changed somewhere else.`);
    this.name = 'MemoChanged';
    this.memo = memo;
    this.theirs = theirs;
  }
}

/**
 * Reads the memo's metadata as it is now. Throws MemoChanged when it differs from `known` (the text the folder
 * scan read), unless `force` (Keep Mine).
 */
export async function current(
  store: MemoStore,
  memo: Memo,
  known: string | undefined,
  force: boolean,
): Promise<{ version: string; bytes: Uint8Array }> {
  let data;
  try {
    data = await store.read(memo.metaPath!);
  } catch (e) {
    if (e instanceof NotFoundError) throw new MemoChanged(memo, null);
    throw e;
  }
  const text = decodeText(data.bytes);
  if (!force && known !== undefined && text !== known) {
    const read = readMetadata(text);
    throw new MemoChanged(memo, read.kind === 'ok' ? read.meta : null);
  }
  return data;
}

export interface RenameOptions {
  readonly now: Date;
  readonly timeZone?: string;
  /** Keep Mine (§10): rename even though the memo changed somewhere else. */
  readonly force?: boolean;
}

/** Renames a memo's files to its new title (§8.2). False when nothing changed. */
export async function renameMemo(
  store: MemoStore,
  memo: Memo,
  title: string,
  known: string | undefined,
  options: RenameOptions,
): Promise<boolean> {
  if (memo.status !== 'ok') throw new Error(`“${memo.title}” can’t be renamed.`);
  const taken = takenBases(
    (await store.list(memo.folder)).map((e) => e.path),
    memo.folder,
  );
  const plan = planRename(memo, title, taken, options.now, (d) => localStamp(d, options.timeZone));
  if (!plan) return false;
  const { version, bytes } = await current(store, memo, known, options.force ?? false);
  const metaPath = memo.metaPath!;
  const text = encodeText(plan.metaText);
  const steps: Step[] = plan.moves.map((m) => moveStep(store, m.from, m.to));
  if (plan.metaPath === metaPath)
    steps.push({
      run: () => store.write(metaPath, text, { expected: version }),
      undo: () => store.write(metaPath, bytes),
    });
  else
    steps.push(
      // The new metadata before the old goes, so the memo is never without one (§3.3).
      {
        run: () => store.write(plan.metaPath, text, { create: true }),
        undo: () => store.remove(plan.metaPath),
      },
      { run: () => store.remove(metaPath), undo: () => store.write(metaPath, bytes) },
    );
  await inOrder(steps);
  return true;
}

/** Moves a memo's files into the trash with a `.deleted.json` beside them (§9). */
export async function trashMemo(store: MemoStore, memo: Memo, now: Date): Promise<TrashItem> {
  const own = memo.metaPath ?? memo.audioPath;
  if (!own) throw new Error(`“${memo.title}” has no files.`);
  const base = splitPath(own).base;
  const trashBase = trashBaseFor(base, trashBases((await store.list(TRASH_DIR)).map((e) => e.name)));
  const info: TrashInfo = { folder: memo.folder, base, deletedAt: now.toISOString() };
  const infoPath = joinPath(TRASH_DIR, trashInfoName(trashBase));
  const files = [memo.audioPath, memo.transcriptPath, memo.metaPath].filter((p): p is string => !!p);
  const to = (path: string) => joinPath(TRASH_DIR, `${trashBase}${path.slice(path.lastIndexOf('.'))}`);
  await inOrder([
    {
      run: () => store.write(infoPath, encodeText(writeTrashInfo(info))),
      undo: () => store.remove(infoPath),
    },
    ...files.map((f) => moveStep(store, f, to(f))),
  ]);
  return { ...info, trashBase, title: memo.title, paths: files.map(to).sort(), infoPath };
}

/** The trashed memos, newest first. */
export async function listTrash(store: MemoStore, now: Date): Promise<TrashItem[]> {
  const entries = (await store.list(TRASH_DIR)).filter((e) => e.kind === 'file');
  const texts = new Map<string, string>();
  await Promise.all(
    entries
      .filter((e) => e.name.endsWith('.json'))
      .map(async (e) => {
        try {
          texts.set(e.path, decodeText((await store.read(e.path)).bytes));
        } catch (err) {
          console.warn(`Couldn’t read ${e.path}:`, err);
        }
      }),
  );
  return readTrash(
    entries.map((e) => e.name),
    texts,
    now,
  );
}

/**
 * Recover (§9): the files go back to the folder they were deleted from, under their old name or the next free
 * one. Returns the memo's list key: its id, or its audio path when it has no metadata.
 */
export async function recoverMemo(store: MemoStore, item: TrashItem): Promise<string> {
  const taken = takenBases(
    (await store.list(item.folder)).map((e) => e.path),
    item.folder,
  );
  const base = trashBaseFor(item.base, taken);
  const back = (path: string) => joinPath(item.folder, `${base}${path.slice(path.lastIndexOf('.'))}`);
  const json = item.paths.find((p) => p.endsWith('.json'));
  const others = item.paths.filter((p) => p !== json);
  const steps = others.map((p) => moveStep(store, p, back(p)));
  let key = others.map(back).find((p) => !p.endsWith('.txt')) ?? '';
  if (json) {
    const bytes = (await store.read(json)).bytes;
    const read = readMetadata(decodeText(bytes));
    if (read.kind === 'ok') {
      key = read.meta.id;
      const audio = others.find((p) => !p.endsWith('.txt'));
      const meta = audio
        ? { ...read.meta, audio: back(audio).slice(back(audio).lastIndexOf('/') + 1) }
        : read.meta;
      const text = encodeText(writeMetadata(meta));
      // Metadata last (§3.3), naming the audio under its name now.
      steps.push(
        { run: () => store.write(back(json), text, { create: true }), undo: () => store.remove(back(json)) },
        { run: () => store.remove(json), undo: () => store.write(json, bytes) },
      );
    } else steps.push(moveStep(store, json, back(json)));
  }
  await inOrder(steps);
  await store.remove(item.infoPath).catch((e: unknown) => console.warn('Couldn’t tidy up the trash:', e));
  return key;
}

/** Delete Now (§9): gone for good. */
export async function deleteForever(store: MemoStore, item: TrashItem): Promise<void> {
  for (const path of [...item.paths, item.infoPath]) {
    try {
      await store.remove(path);
    } catch (e) {
      if (!(e instanceof NotFoundError)) throw e;
    }
  }
}

/** Removes trashed memos older than 30 days (§9); how many went. */
export async function emptyOldTrash(store: MemoStore, now: Date): Promise<number> {
  const old = expiredTrash(await listTrash(store, now), now);
  for (const item of old) await deleteForever(store, item);
  return old.length;
}

export interface TrimOptions {
  readonly now: Date;
  readonly timeZone?: string;
}

/** What Undo needs to put a trimmed memo back (§7). */
export interface Untrim {
  /** The audio before the trim, in the trash. */
  readonly item: TrashItem;
  readonly durationMs: number;
  readonly peaks: string;
  readonly transcript: MemoMetadata['transcript'];
}

/**
 * Trims a WebM memo to `startMs`…`endMs` (§7): a copy of the audio goes to the trash first, then the trimmed
 * audio replaces it, then the details take the new length and waveform. Throws MemoChanged when the memo changed
 * somewhere else.
 */
export async function trimMemo(
  store: MemoStore,
  memo: Memo,
  startMs: number,
  endMs: number,
  known: string | undefined,
  options: TrimOptions,
): Promise<Untrim> {
  if (memo.status !== 'ok' || !memo.meta || !memo.audioPath)
    throw new Error(`“${memo.title}” can’t be trimmed.`);
  const meta = memo.meta;
  const metaPath = memo.metaPath!;
  const audioPath = memo.audioPath;
  const { version: metaVersion, bytes: metaBytes } = await current(store, memo, known, false);
  const audio = await store.read(audioPath);
  const trimmed = trimWebm(audio.bytes, startMs, endMs);
  if (!trimmed.ok) throw new Error(trimmed.reason);
  const { base } = splitPath(audioPath);
  const before = beforeTrimBase(base, localStamp(options.now, options.timeZone), options.now.getUTCSeconds());
  const trashBase = trashBaseFor(before, trashBases((await store.list(TRASH_DIR)).map((e) => e.name)));
  const info: TrashInfo = { folder: memo.folder, base: before, deletedAt: options.now.toISOString() };
  const infoPath = joinPath(TRASH_DIR, trashInfoName(trashBase));
  const copyPath = joinPath(TRASH_DIR, `${trashBase}${audioPath.slice(audioPath.lastIndexOf('.'))}`);
  const next = {
    ...meta,
    durationMs: trimmed.durationMs,
    peaks: trimPeaks(meta.peaks, meta.durationMs, startMs, endMs),
    // The transcript stays, marked as made before the trim (§7).
    transcript: meta.transcript ? { ...meta.transcript, beforeTrim: true as const } : null,
    modified: options.now.toISOString(),
  };
  await inOrder([
    {
      run: () => store.write(infoPath, encodeText(writeTrashInfo(info))),
      undo: () => store.remove(infoPath),
    },
    { run: () => store.write(copyPath, audio.bytes, { create: true }), undo: () => store.remove(copyPath) },
    {
      run: () => store.write(audioPath, trimmed.bytes, { expected: audio.version }),
      undo: () => store.write(audioPath, audio.bytes),
    },
    {
      run: () => store.write(metaPath, encodeText(writeMetadata(next)), { expected: metaVersion }),
      undo: () => store.write(metaPath, metaBytes),
    },
  ]);
  return {
    item: { ...info, trashBase, title: `${meta.title} (before trim)`, paths: [copyPath], infoPath },
    durationMs: meta.durationMs,
    peaks: meta.peaks,
    transcript: meta.transcript,
  };
}

/** Undo of a trim (§7): the audio from before comes back from the trash, with its length and waveform. */
export async function untrimMemo(store: MemoStore, memo: Memo, untrim: Untrim, now: Date): Promise<void> {
  if (!memo.meta || !memo.metaPath || !memo.audioPath) throw new Error(`“${memo.title}” has no audio file.`);
  const audioPath = memo.audioPath;
  const metaPath = memo.metaPath;
  const previous = (await store.read(untrim.item.paths[0]!)).bytes;
  const audio = await store.read(audioPath);
  const meta = await store.read(metaPath);
  const restored = {
    ...memo.meta,
    durationMs: untrim.durationMs,
    peaks: untrim.peaks,
    // Transcribed again since the trim: the new one stays.
    transcript: memo.meta.transcript?.beforeTrim ? untrim.transcript : memo.meta.transcript,
    modified: now.toISOString(),
  };
  await inOrder([
    {
      run: () => store.write(audioPath, previous, { expected: audio.version }),
      undo: () => store.write(audioPath, audio.bytes),
    },
    {
      run: () => store.write(metaPath, encodeText(writeMetadata(restored)), { expected: meta.version }),
      undo: () => store.write(metaPath, meta.bytes),
    },
  ]);
  await deleteForever(store, untrim.item);
}

/** Mends renames a crash cut short (§8.2); true when any was mended. */
export async function mendRenames(store: MemoStore, memos: readonly Memo[]): Promise<boolean> {
  let mended = false;
  for (const mend of planMends(memos)) {
    const old = mend.memo.metaPath!;
    const text = encodeText(mend.metaText);
    try {
      await inOrder([
        ...mend.moves.map((m) => moveStep(store, m.from, m.to)),
        {
          run: () => store.write(mend.metaPath, text, { create: true }),
          undo: () => store.remove(mend.metaPath),
        },
        { run: () => store.remove(old), undo: () => Promise.resolve() },
      ]);
      mended = true;
    } catch (e) {
      console.warn(`Couldn’t mend “${mend.memo.title}”:`, e);
    }
  }
  return mended;
}
