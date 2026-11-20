/**
 * Folders through the store (PRD §11): moving a memo into one, and making, renaming and removing them. Like the
 * other changes, each runs as steps that undo themselves when a later one fails.
 */
import {
  DEFAULT_FOLDER,
  PRIVATE_DIR,
  folderName,
  freeFolderName,
  memoFolders,
  nameKey,
  planMove,
  takenBases,
  type Memo,
} from '@voxlet/core';
import { ConflictError, NotFoundError, encodeText, joinPath, type MemoStore } from '../platform/store.ts';
import { current, inOrder, moveStep, type Step } from './changes.ts';

export interface MoveOptions {
  readonly now: Date;
  /** Keep Mine (§10): move even though the memo changed somewhere else. */
  readonly force?: boolean;
}

/** Moves a memo's files into `folder` (`''` for Unfiled). False when it's there already. */
export async function moveMemo(
  store: MemoStore,
  memo: Memo,
  folder: string,
  known: string | undefined,
  options: MoveOptions,
): Promise<boolean> {
  if (memo.status !== 'ok') throw new Error(`“${memo.title}” can’t be moved.`);
  const taken = takenBases(
    (await store.list(folder)).map((e) => e.path),
    folder,
  );
  const plan = planMove(memo, folder, taken, options.now);
  if (!plan) return false;
  const { bytes } = await current(store, memo, known, options.force ?? false);
  const metaPath = memo.metaPath!;
  const steps: Step[] = plan.moves.map((m) => moveStep(store, m.from, m.to));
  steps.push(
    // The new metadata before the old goes, so the memo is never without one (§3.3).
    {
      run: () => store.write(plan.metaPath, encodeText(plan.metaText), { create: true }),
      undo: () => store.remove(plan.metaPath),
    },
    { run: () => store.remove(metaPath), undo: () => store.write(metaPath, bytes) },
  );
  await inOrder(steps);
  return true;
}

/** The folders in the memo folder now. */
async function foldersIn(store: MemoStore): Promise<string[]> {
  return memoFolders((await store.list('')).filter((e) => e.kind === 'dir').map((e) => e.path));
}

/** New Folder (§11): `New Folder`, numbered when taken, or the name given. Returns its name. */
export async function makeFolder(store: MemoStore, typed = DEFAULT_FOLDER): Promise<string> {
  const name = freeFolderName(folderName(typed) ?? DEFAULT_FOLDER, await foldersIn(store));
  await store.makeDir(name);
  return name;
}

/** Makes a folder unless it's there already. */
async function ensureDir(store: MemoStore, path: string): Promise<void> {
  await store.makeDir(path).catch((e: unknown) => {
    if (!(e instanceof ConflictError)) throw e;
  });
}

/** Removes an empty folder unless it's gone already. */
async function dropDir(store: MemoStore, path: string): Promise<void> {
  await store.removeDir(path).catch((e: unknown) => {
    if (!(e instanceof NotFoundError)) throw e;
  });
}

/** The steps that move every file in `from` into a new folder `to`, and remove `from`. */
async function moveAll(store: MemoStore, from: string, to: string): Promise<Step[]> {
  const entries = await store.list(from);
  if (entries.some((e) => e.kind === 'dir'))
    throw new Error(`“${from}” has folders inside it. Rename it in the file manager instead.`);
  return [
    { run: () => store.makeDir(to), undo: () => store.removeDir(to) },
    ...entries.map((e) => moveStep(store, e.path, joinPath(to, e.name))),
    { run: () => dropDir(store, from), undo: () => ensureDir(store, from) },
  ];
}

/**
 * Rename Folder (§11): its files move into a folder with the new name. Returns the name it has now: the old one
 * when the typed name is empty or the same.
 */
export async function renameFolder(store: MemoStore, from: string, typed: string): Promise<string> {
  const name = folderName(typed);
  if (!name || name === from) return from;
  const others = (await foldersIn(store)).filter((f) => f !== from);
  if (others.some((f) => nameKey(f) === nameKey(name)))
    throw new Error(`A folder named “${name}” already exists.`);
  if (nameKey(name) === nameKey(from)) {
    // Only the case or Unicode form changes, and most disks call that the same name: go by way of a folder of the app's own.
    const between = `${PRIVATE_DIR}/renaming`;
    await ensureDir(store, PRIVATE_DIR);
    await inOrder([
      ...(await moveAll(store, from, between)),
      ...(await movesAfter(store, from, between, name)),
    ]);
  } else await inOrder(await moveAll(store, from, name));
  return name;
}

/** The second hop of a case-only rename, planned from the first one's files. */
async function movesAfter(store: MemoStore, from: string, between: string, to: string): Promise<Step[]> {
  const names = (await store.list(from)).map((e) => e.name);
  return [
    { run: () => store.makeDir(to), undo: () => store.removeDir(to) },
    ...names.map((n) => moveStep(store, joinPath(between, n), joinPath(to, n))),
    { run: () => dropDir(store, between), undo: () => ensureDir(store, between) },
  ];
}

/** Files the system leaves in folders, which don't keep a folder from being removed. */
const LITTER = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);

/**
 * Removes a folder whose memos have gone to the trash (§11). False when other files are still in it: they stay,
 * and so does the folder.
 */
export async function removeFolder(store: MemoStore, folder: string): Promise<boolean> {
  const entries = await store.list(folder);
  if (entries.some((e) => !LITTER.has(e.name))) return false;
  for (const e of entries) await store.remove(e.path);
  await dropDir(store, folder);
  return true;
}
