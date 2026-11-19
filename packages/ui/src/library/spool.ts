/**
 * Crash safety (PRD §5.4): the recording in progress is written into the folder as it arrives, so a crash, a
 * power cut or a killed app loses at most the last second. The store only writes whole files, so the audio goes
 * into parts of PART_CHUNKS chunks each; the part being filled is written again with each chunk.
 *
 * `.voxlet/recording/<id>.json` holds the start time and type; `<id>.0000.part`, `<id>.0001.part`… hold the audio
 * in order. Joined, the parts are the recording as MediaRecorder gave it.
 */
import {
  PRIVATE_DIR,
  TRASH_DIR,
  extensionForMime,
  finishWebm,
  localStamp,
  stampText,
  trashBaseFor,
  trashBases,
  trashInfoName,
  writeTrashInfo,
} from '@voxlet/core';
import type { Recording } from '../audio/recorder.ts';
import { decodeText, encodeText, joinPath, type Entry, type MemoStore } from '../platform/store.ts';

export const SPOOL_DIR = `${PRIVATE_DIR}/recording`;
/** One part holds this many one-second chunks: a minute of audio, about 360 KB. */
export const PART_CHUNKS = 60;
/** A spool written to this recently may belong to a recording still going in another window: it isn't a leftover. */
export const LIVE_MS = 10_000;

interface SpoolInfo {
  readonly startedAt: string;
  readonly mime: string;
}

const partName = (id: string, n: number): string => `${id}.${String(n).padStart(4, '0')}.part`;

/** One recording being written into the folder. Writes go one at a time, in order. */
export class RecordingSpool {
  readonly id: string;
  readonly #store: MemoStore;
  readonly #onError: (e: unknown) => void;
  #part: Uint8Array[] = [];
  #partIndex = 0;
  #chunks = 0;
  #queue: Promise<void>;
  #failed = false;

  /** Starts a spool; `onError` hears about the first write that fails (recording goes on regardless). */
  constructor(store: MemoStore, info: { startedAt: Date; mime: string }, onError: (e: unknown) => void) {
    this.id = crypto.randomUUID();
    this.#store = store;
    this.#onError = onError;
    const json: SpoolInfo = { startedAt: info.startedAt.toISOString(), mime: info.mime };
    this.#queue = this.#run(() =>
      store.write(this.#path(`${this.id}.json`), encodeText(JSON.stringify(json))),
    );
  }

  /** Adds the next chunk and writes the part it falls in. */
  add(chunk: Blob): void {
    if (this.#chunks > 0 && this.#chunks % PART_CHUNKS === 0) {
      this.#part = [];
      this.#partIndex++;
    }
    this.#chunks++;
    const part = this.#part;
    const index = this.#partIndex;
    const read = chunk.arrayBuffer();
    this.#queue = this.#queue.then(async () => {
      part.push(new Uint8Array(await read));
      // A later chunk in the same part writes it again with this one in it.
      if (part.length !== Math.min(PART_CHUNKS, this.#chunks - index * PART_CHUNKS)) return;
      await this.#run(() => this.#store.write(this.#path(partName(this.id, index)), concat(part)));
    });
  }

  /** Waits for every write so far. */
  flushed(): Promise<void> {
    return this.#queue;
  }

  /** The recording was saved, or thrown away on purpose: its spool goes. */
  async discard(): Promise<void> {
    await this.#queue;
    // Only what is there: a part that was never written (it stopped in its first second) isn't.
    const mine = (await this.#store.list(SPOOL_DIR)).filter((e) => e.name.startsWith(`${this.id}.`));
    await removeAll(
      this.#store,
      mine.map((e) => e.path),
    );
  }

  #path(name: string): string {
    return joinPath(SPOOL_DIR, name);
  }

  async #run(write: () => Promise<unknown>): Promise<void> {
    try {
      await write();
    } catch (e) {
      if (this.#failed) return;
      this.#failed = true;
      this.#onError(e);
    }
  }
}

/** A recording that didn't finish: the app stopped before saving it (§5.4). */
export interface Leftover {
  readonly id: string;
  /** The joined audio, finished when it could be (duration and cues). */
  readonly recording: Recording;
  /** Every file of its spool. */
  readonly paths: readonly string[];
}

/**
 * The unfinished recordings in the folder, oldest first. `skip` names spools that are this window's own; spools
 * written in the last LIVE_MS are skipped too, as another window may still be recording into them.
 */
export async function findLeftovers(
  store: MemoStore,
  now: number,
  skip: ReadonlySet<string> = new Set(),
): Promise<Leftover[]> {
  const entries = (await store.list(SPOOL_DIR)).filter((e) => e.kind === 'file');
  const byId = new Map<string, Entry[]>();
  for (const e of entries) {
    const id = e.name.slice(0, e.name.indexOf('.'));
    if (id && !skip.has(id)) byId.set(id, [...(byId.get(id) ?? []), e]);
  }
  const found: Leftover[] = [];
  for (const [id, files] of byId) {
    if (files.some((f) => f.modified > now - LIVE_MS)) continue;
    const leftover = await readLeftover(store, id, files);
    if (leftover) found.push(leftover);
  }
  return found.sort((a, b) => a.recording.startedAt.getTime() - b.recording.startedAt.getTime());
}

async function readLeftover(store: MemoStore, id: string, files: readonly Entry[]): Promise<Leftover | null> {
  const paths = files.map((f) => f.path);
  const json = files.find((f) => f.name === `${id}.json`);
  const parts = files.filter((f) => f.name.endsWith('.part')).sort((a, b) => a.name.localeCompare(b.name));
  let info: SpoolInfo = { startedAt: '', mime: 'audio/webm' };
  if (json) {
    try {
      info = {
        ...info,
        ...(JSON.parse(decodeText((await store.read(json.path)).bytes)) as Partial<SpoolInfo>),
      };
    } catch (e) {
      console.warn('Couldn’t read an unfinished recording’s details:', e);
    }
  }
  const raw = concat(await Promise.all(parts.map(async (p) => (await store.read(p.path)).bytes)));
  if (raw.length === 0) {
    // Nothing was recorded: the spool is only clutter.
    await removeAll(store, paths);
    return null;
  }
  let bytes = raw;
  let durationMs = 0;
  if (info.mime.startsWith('audio/webm')) {
    const done = finishWebm(raw);
    if (done.ok) ({ bytes, durationMs } = done);
    else console.warn('Kept an unfinished recording as it was:', done.reason);
  }
  const started = new Date(info.startedAt);
  const startedAt = Number.isNaN(started.getTime())
    ? new Date(Math.min(...files.map((f) => f.modified || Date.now())))
    : started;
  return { id, paths, recording: { bytes, mime: info.mime, startedAt, durationMs, peaks: '' } };
}

/** Removes a leftover's spool, once it is saved or in the trash. */
export function removeLeftover(store: MemoStore, leftover: Leftover): Promise<void> {
  return removeAll(store, leftover.paths);
}

/** Discard (§5.4): the audio goes to the trash, not away, and the spool is removed. */
export async function trashLeftover(
  store: MemoStore,
  leftover: Leftover,
  now: Date,
  timeZone?: string,
): Promise<void> {
  const { recording } = leftover;
  const base = `${stampText(localStamp(recording.startedAt, timeZone))} Unfinished recording`;
  const trashBase = trashBaseFor(base, trashBases((await store.list(TRASH_DIR)).map((e) => e.name)));
  const info = { folder: '', base, deletedAt: now.toISOString() };
  await store.write(joinPath(TRASH_DIR, trashInfoName(trashBase)), encodeText(writeTrashInfo(info)));
  await store.write(joinPath(TRASH_DIR, `${trashBase}.${extensionForMime(recording.mime)}`), recording.bytes);
  await removeLeftover(store, leftover);
}

async function removeAll(store: MemoStore, paths: readonly string[]): Promise<void> {
  for (const path of paths) await store.remove(path);
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
