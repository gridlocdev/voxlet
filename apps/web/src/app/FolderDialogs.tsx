import { useState } from 'preact/hooks';
import { folderName, matchesWords, nameKey, searchWords } from '@voxlet/core';
import { Dialog, ListPopup } from '@voxlet/ui';
import type { AppController } from './controller.ts';
import type { FolderDeletion } from './sidebar.ts';

/**
 * Move to Folder… (§11): Unfiled and every folder but the memo's own; typing narrows them. A typed name no folder
 * has is offered last as a new folder, so Enter on it makes the folder and moves the memo there.
 */
export function MoveDialog({ app }: { readonly app: AppController }) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const memo = app.selectedMemo.value;
  const folders = app.library.value?.folders.value ?? [];
  const words = searchWords(query);
  const targets: { folder: string; label: string; create?: boolean }[] = [
    { folder: '', label: 'Unfiled' },
    ...folders.map((f) => ({ folder: f, label: f })),
  ].filter((t) => t.folder !== memo?.folder && matchesWords(words, t.label));
  const typed = folderName(query);
  if (typed && !folders.some((f) => nameKey(f) === nameKey(typed)))
    targets.push({ folder: typed, label: `New Folder “${typed}”`, create: true });
  const pick = (i: number) => {
    const target = targets[i];
    app.close();
    if (target && memo) void app.sidebar.move(memo.key, target.folder, { create: target.create });
  };
  return (
    <ListPopup
      label="Move to Folder"
      placeholder="Move to folder…"
      query={query}
      onQuery={(q) => {
        setQuery(q);
        setIndex(0);
      }}
      index={index}
      onIndex={setIndex}
      count={targets.length}
      onPick={pick}
      onClose={() => app.close()}
      empty={!query.trim() && folders.length === 0 ? 'No folders yet. Type a name to make one.' : undefined}
    >
      {targets.map((t, i) => (
        <li
          key={t.create ? `new:${t.folder}` : t.folder}
          id={`vx-palette-${i}`}
          role="option"
          aria-selected={i === index}
          onPointerMove={() => setIndex(i)}
          onClick={() => pick(i)}
        >
          <span class="vx-palette-title">{t.label}</span>
        </li>
      ))}
    </ListPopup>
  );
}

/** Delete Folder asks first (§11); its recordings go to Recently Deleted, and Undo brings it all back. */
export function DeleteFolderDialog({
  app,
  asked,
}: {
  readonly app: AppController;
  readonly asked: FolderDeletion;
}) {
  const cancel = () => (app.sidebar.confirmDelete.value = null);
  const what = asked.count === 1 ? '1 recording' : `${asked.count} recordings`;
  return (
    <Dialog
      title={asked.count ? `Delete “${asked.folder}” and its ${what}?` : `Delete “${asked.folder}”?`}
      onClose={cancel}
      onSubmit={() => void app.sidebar.deleteFolder()}
      actions={
        <>
          <button type="button" class="vx-button" data-autofocus onClick={cancel}>
            Cancel
          </button>
          <button type="submit" class="vx-button vx-button-danger">
            Delete
          </button>
        </>
      }
    >
      <p>{asked.count ? 'The recordings go to Recently Deleted.' : 'The folder is empty.'}</p>
    </Dialog>
  );
}
