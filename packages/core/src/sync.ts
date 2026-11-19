/**
 * Sync between the desktop folder and a NAS server (PRD §12), as a plan: each memo id compared three ways, the
 * last synced state (the base), this folder and the server. Nothing here reads or writes; the caller carries out
 * the plan.
 */

/** A memo's files: folder-relative path → version (SHA-256 in hex). */
export type SyncFiles = Readonly<Record<string, string>>;

/** Memo id → its files. */
export type SyncSide = ReadonlyMap<string, SyncFiles>;

export type SyncAction =
  /** This folder's files go to the server. */
  | { readonly kind: 'push'; readonly id: string }
  /** The server's files come here. */
  | { readonly kind: 'pull'; readonly id: string }
  /** Deleted here and unchanged there: the server moves it to its trash. */
  | { readonly kind: 'trash-remote'; readonly id: string }
  /** Deleted there and unchanged here: it goes to this folder's trash. */
  | { readonly kind: 'trash-local'; readonly id: string }
  /** The same on both sides: the base becomes it. */
  | { readonly kind: 'same'; readonly id: string }
  /** Gone on both sides: the base forgets it. */
  | { readonly kind: 'forget'; readonly id: string }
  /** Changed on both sides, or deleted on one and changed on the other: the user chooses. */
  | {
      readonly kind: 'conflict';
      readonly id: string;
      readonly local: 'changed' | 'deleted';
      readonly remote: 'changed' | 'deleted';
    };

/** The same paths with the same versions. */
export function sameFiles(a: SyncFiles | undefined, b: SyncFiles | undefined): boolean {
  if (!a || !b) return a === b;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => b[k] === a[k]);
}

/** What one pass does, memo by memo, in id order. */
export function syncPlan(base: SyncSide, local: SyncSide, remote: SyncSide): SyncAction[] {
  const ids = [...new Set([...base.keys(), ...local.keys(), ...remote.keys()])].sort();
  return ids.flatMap((id): SyncAction[] => {
    const b = base.get(id);
    const l = local.get(id);
    const r = remote.get(id);
    if (sameFiles(l, r)) return [{ kind: l ? 'same' : 'forget', id }];
    if (!b) {
      if (l && r) return [{ kind: 'conflict', id, local: 'changed', remote: 'changed' }];
      return [{ kind: l ? 'push' : 'pull', id }];
    }
    const localChanged = !sameFiles(b, l);
    const remoteChanged = !sameFiles(b, r);
    if (localChanged && remoteChanged)
      return [{ kind: 'conflict', id, local: l ? 'changed' : 'deleted', remote: r ? 'changed' : 'deleted' }];
    if (localChanged) return [{ kind: l ? 'push' : 'trash-remote', id }];
    return [{ kind: r ? 'pull' : 'trash-local', id }];
  });
}

/**
 * How one side's files become the other's: renames where a file kept its version under a new path, then the
 * files to copy (new or changed), then the ones to delete. Copies run audio before metadata, so the metadata
 * never names audio that isn't there yet.
 */
export interface SyncSteps {
  readonly moves: readonly { readonly from: string; readonly to: string }[];
  readonly copies: readonly string[];
  readonly removes: readonly string[];
}

export function syncSteps(from: SyncFiles, to: SyncFiles): SyncSteps {
  const moves: { from: string; to: string }[] = [];
  const leftover = new Set(Object.keys(to).filter((p) => !(p in from)));
  const copies: string[] = [];
  for (const [path, version] of Object.entries(from)) {
    if (to[path] === version) continue;
    if (!(path in to)) {
      const old = [...leftover].find((p) => to[p] === version);
      if (old !== undefined) {
        leftover.delete(old);
        moves.push({ from: old, to: path });
        continue;
      }
    }
    copies.push(path);
  }
  const metadataLast = (p: string) => (p.endsWith('.json') ? 1 : 0);
  copies.sort((a, b) => metadataLast(a) - metadataLast(b));
  return { moves, copies, removes: [...leftover] };
}
