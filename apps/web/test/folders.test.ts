import { describe, expect, it } from 'vitest';
import { ALL, UNFILED, folderView } from '../src/index.ts';
import { makeApp, record, type TestApp } from './helpers.ts';

const settle = (t: TestApp) => t.app.whenSaved();
const shown = (t: TestApp) => t.app.sidebar.visible.value.map((m) => m.title);
const own = (t: TestApp) => t.store.paths().filter((p) => !p.startsWith('.voxlet'));

async function withMemos(...titles: string[]): Promise<TestApp> {
  const t = await makeApp();
  for (const title of titles) {
    await record(t, 2000);
    await settle(t);
    t.catalog.run('edit.rename');
    await t.app.edits.finishRename(title);
  }
  return t;
}

describe('folders (PRD §11)', () => {
  it('⌘⇧N makes “New Folder”, shows it and names it in place; Undo removes it', async () => {
    const t = await withMemos();
    t.catalog.run('folder.new');
    await settle(t);
    expect(t.app.library.value!.folders.value).toEqual(['New Folder']);
    expect(t.app.sidebar.view.value).toEqual(folderView('New Folder'));
    expect(t.app.sidebar.renaming.value).toBe('New Folder');
    await t.app.sidebar.finishRename('Work');
    expect(t.app.library.value!.folders.value).toEqual(['Work']);
    expect(t.app.sidebar.view.value).toEqual(folderView('Work'));
    t.catalog.run('edit.undo');
    await settle(t);
    expect(t.app.library.value!.folders.value).toEqual(['New Folder']);
    t.catalog.run('edit.undo');
    await settle(t);
    expect(t.app.library.value!.folders.value).toEqual([]);
    expect(t.app.sidebar.view.value).toEqual(ALL);
  });

  it('records into the folder shown, and into Unfiled from All Recordings (§5.1)', async () => {
    const t = await withMemos();
    await t.app.sidebar.newFolder();
    await t.app.sidebar.finishRename('Work');
    await record(t, 2000);
    await settle(t);
    expect(t.app.memos.value.map((m) => m.folder)).toEqual(['Work']);
    t.app.sidebar.show(ALL);
    await record(t, 2000);
    await settle(t);
    expect(t.app.memos.value.map((m) => m.folder).sort()).toEqual(['', 'Work']);
  });

  it('moves the selected memo, selects the next one shown, and Undo moves it back', async () => {
    const t = await withMemos('One', 'Two');
    await t.app.sidebar.newFolder();
    await t.app.sidebar.finishRename('Work');
    t.app.sidebar.show(UNFILED);
    const two = t.app.memos.value.find((m) => m.title === 'Two')!;
    await t.app.select(two.key);
    t.catalog.run('edit.move');
    expect(t.app.dialog.value).toBe('move');
    t.app.close();
    await t.app.sidebar.move(two.key, 'Work');
    expect(own(t)).toContain(`Work/${two.audioPath}`);
    expect(shown(t)).toEqual(['One']);
    expect(t.app.selected.value).toBe(t.app.memos.value.find((m) => m.title === 'One')!.key);
    expect(t.app.notice.value?.text).toBe('Moved “Two” to “Work”.');
    t.catalog.run('edit.undo');
    await settle(t);
    expect(own(t)).toContain(two.audioPath);
    t.catalog.run('edit.redo');
    await settle(t);
    expect(t.app.memos.value.find((m) => m.key === two.key)!.folder).toBe('Work');
  });

  it('moves into a folder it makes, and Undo removes the folder again', async () => {
    const t = await withMemos('One');
    const key = t.app.memos.value[0]!.key;
    await t.app.sidebar.move(key, 'Ideas', { create: true });
    expect(t.app.library.value!.folders.value).toEqual(['Ideas']);
    expect(t.app.memos.value[0]!.folder).toBe('Ideas');
    expect(t.app.notice.value?.text).toBe('Moved “One” to “Ideas”.');
    t.catalog.run('edit.undo');
    await settle(t);
    expect(t.app.memos.value[0]!.folder).toBe('');
    expect(t.app.library.value!.folders.value).toEqual([]);
    t.catalog.run('edit.redo');
    await settle(t);
    expect(t.app.memos.value[0]!.folder).toBe('Ideas');
  });

  it('renames a folder, and Undo puts the old name back', async () => {
    const t = await withMemos('One');
    await t.app.sidebar.newFolder();
    await t.app.sidebar.finishRename('Work');
    await t.app.sidebar.move(t.app.memos.value[0]!.key, 'Work');
    t.catalog.run('folder.rename');
    expect(t.app.sidebar.renaming.value).toBe('Work');
    await t.app.sidebar.finishRename('Projects');
    expect(t.app.memos.value[0]!.folder).toBe('Projects');
    t.catalog.run('edit.undo');
    await settle(t);
    expect(t.app.memos.value[0]!.folder).toBe('Work');
    expect(t.app.sidebar.view.value).toEqual(folderView('Work'));
  });

  it('says why a rename failed', async () => {
    const t = await withMemos();
    await t.app.sidebar.newFolder();
    await t.app.sidebar.finishRename('Work');
    await t.app.sidebar.newFolder();
    await t.app.sidebar.finishRename('work');
    expect(t.app.notice.value).toMatchObject({
      text: 'Couldn’t rename “New Folder”: A folder named “work” already exists.',
      tone: 'error',
    });
  });

  it('deletes a folder after asking; its memos go to the trash; Undo brings them back', async () => {
    const t = await withMemos('One', 'Two');
    await t.app.sidebar.newFolder();
    await t.app.sidebar.finishRename('Work');
    for (const m of t.app.memos.value) await t.app.sidebar.move(m.key, 'Work');
    t.catalog.run('folder.delete');
    expect(t.app.sidebar.confirmDelete.value).toEqual({ folder: 'Work', count: 2 });
    expect(t.app.blocked()).toBe(true);
    await t.app.sidebar.deleteFolder();
    expect(t.app.memos.value).toEqual([]);
    expect(t.app.library.value!.folders.value).toEqual([]);
    expect(t.app.sidebar.view.value).toEqual(ALL);
    expect(t.app.notice.value?.text).toBe('Deleted “Work”.');
    t.app.notice.value!.action!.run();
    await settle(t);
    expect(t.app.memos.value.map((m) => m.folder)).toEqual(['Work', 'Work']);
    expect(t.app.sidebar.view.value).toEqual(folderView('Work'));
  });
});

describe('search (PRD §16)', () => {
  it('filters the list shown by every word, ignoring case and accents', async () => {
    const t = await withMemos('Café plans', 'Kitchen idea', 'Cafe idea');
    t.app.sidebar.query.value = 'CAFE';
    expect(shown(t)).toEqual(['Cafe idea', 'Café plans']);
    t.app.sidebar.query.value = 'idea cafe';
    expect(shown(t)).toEqual(['Cafe idea']);
    await t.app.select(null);
    t.app.moveSelection(1);
    expect(t.app.selectedMemo.value?.title).toBe('Cafe idea');
    t.app.sidebar.query.value = '';
    expect(shown(t)).toHaveLength(3);
  });

  it('⌘⇧S hides and shows the sidebar, and remembers it', async () => {
    const t = await withMemos();
    t.catalog.run('view.sidebar');
    expect(t.app.settings.value.sidebar).toBe(false);
    t.catalog.run('view.sidebar');
    expect(t.app.settings.value.sidebar).toBe(true);
  });
});
