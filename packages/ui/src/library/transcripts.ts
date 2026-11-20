/**
 * Writing and removing a memo's transcript (PRD §15): `<base>.txt` and the `transcript` details in its metadata.
 * The text is written before the metadata names it and the metadata lets go of it before the text goes, so a
 * `transcript` entry always has its file (§3.2, §3.3).
 */
import { splitPath, writeMetadata, type Memo, type TranscriptInfo } from '@voxlet/core';
import { NotFoundError, decodeText, encodeText, joinPath, type MemoStore } from '../platform/store.ts';
import { current, inOrder, type Step } from './changes.ts';

/** A transcript as it was, for Undo. */
export interface TranscriptCopy {
  readonly text: string;
  readonly info: TranscriptInfo;
}

const writable = (memo: Memo) => {
  if (memo.status !== 'ok' || !memo.meta || !memo.metaPath || !memo.audioPath)
    throw new Error(`“${memo.title}” can’t be given a transcript.`);
  return { meta: memo.meta, metaPath: memo.metaPath, audioPath: memo.audioPath };
};

/** The transcript file a memo has, or would have. */
export function transcriptPathOf(memo: Memo): string | null {
  if (memo.transcriptPath) return memo.transcriptPath;
  if (!memo.audioPath) return null;
  const { folder, base } = splitPath(memo.audioPath);
  return joinPath(folder, `${base}.txt`);
}

/** The transcript as it is now, or null when there is none. */
export async function readTranscript(store: MemoStore, memo: Memo): Promise<TranscriptCopy | null> {
  if (!memo.transcriptPath || !memo.meta?.transcript) return null;
  try {
    return { text: decodeText((await store.read(memo.transcriptPath)).bytes), info: memo.meta.transcript };
  } catch (e) {
    if (e instanceof NotFoundError) return null;
    throw e;
  }
}

/**
 * Writes `text` as the memo's transcript, replacing any it had (§15). Throws MemoChanged when its metadata changed
 * elsewhere since `known` was read, unless `force`.
 */
export async function writeTranscript(
  store: MemoStore,
  memo: Memo,
  copy: TranscriptCopy,
  known: string | undefined,
  force = false,
): Promise<void> {
  const { meta, metaPath } = writable(memo);
  const txtPath = transcriptPathOf(memo)!;
  const { version, bytes } = await current(store, memo, known, force);
  // The listing says whether the file is there; one it missed makes the create fail rather than be overwritten.
  const old = memo.transcriptPath ? await store.read(memo.transcriptPath) : null;
  const next = { ...meta, transcript: copy.info, modified: copy.info.at };
  await inOrder([
    {
      run: () =>
        store.write(txtPath, encodeText(copy.text), old ? { expected: old.version } : { create: true }),
      undo: () => (old ? store.write(txtPath, old.bytes) : store.remove(txtPath)),
    },
    {
      run: () => store.write(metaPath, encodeText(writeMetadata(next)), { expected: version }),
      undo: () => store.write(metaPath, bytes),
    },
  ]);
}

/** Delete Transcript (§15): the metadata lets go of it, then the file goes. Returns what was there, for Undo. */
export async function removeTranscript(
  store: MemoStore,
  memo: Memo,
  known: string | undefined,
  now: Date,
): Promise<TranscriptCopy | null> {
  const { meta, metaPath } = writable(memo);
  const copy = await readTranscript(store, memo);
  if (!copy || !memo.transcriptPath) return null;
  const txtPath = memo.transcriptPath;
  const { version, bytes } = await current(store, memo, known, false);
  const txt = await store.read(txtPath);
  const next = { ...meta, transcript: null, modified: now.toISOString() };
  const steps: Step[] = [
    {
      run: () => store.write(metaPath, encodeText(writeMetadata(next)), { expected: version }),
      undo: () => store.write(metaPath, bytes),
    },
    { run: () => store.remove(txtPath), undo: () => store.write(txtPath, txt.bytes) },
  ];
  await inOrder(steps);
  return copy;
}
