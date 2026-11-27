/**
 * Every command in the app (PRD §17). The keyboard, ⌘K, the menu bar, toolbar buttons, the Keyboard Shortcuts
 * window and docs/controls.md all come from this list.
 */
import type { RecordingSource } from '@voxlet/core';
import { CommandCatalog, type CommandSpec } from '@voxlet/ui';
import type { AppController, DialogKind } from './controller.ts';

/** The command that opens each dialog: with that dialog open, its own shortcut still closes it. */
const DIALOG_COMMAND: Readonly<Record<DialogKind, string>> = {
  commands: 'help.commands',
  shortcuts: 'help.shortcuts',
  settings: 'app.settings',
  trash: 'file.trash',
  move: 'edit.move',
};

/** What runs while the trim view is open (§7). */
const TRIM_COMMANDS = new Set([
  'edit.trim',
  'playback.toggle',
  'playback.back',
  'playback.forward',
  'help.commands',
]);

/** The Record from commands (§5.5): source, the words in the title, what it records, and search words. */
const RECORD_FROM: readonly (readonly [RecordingSource, string, string, string])[] = [
  ['mic', 'Microphone', 'your voice', 'source input voice'],
  ['system', 'System Audio', 'the sound the computer plays', 'source computer sound video call loopback'],
  [
    'both',
    'Microphone + System Audio',
    'your voice and the sound the computer plays, as for a call',
    'source call meeting both mix',
  ],
];

export function buildCommands(app: AppController): CommandCatalog {
  const inFolder = () => app.sidebar.view.value.kind === 'folder';
  /** Every command that changes the folder is off while it's open read-only, and says why. */
  const readOnly = () => (app.readOnly.value ? 'The folder is open read-only' : null);
  const notWebm = () => {
    const path = app.selectedMemo.value?.audioPath;
    return path && !path.toLowerCase().endsWith('.webm') ? 'Trim works on WebM memos' : null;
  };
  const hasAudio = () => !!app.player.current.value || !!app.selectedMemo.value?.audioPath;
  const specs: CommandSpec[] = [
    {
      id: 'record.toggle',
      title: 'New Recording',
      description: 'Start recording into the folder, or stop and save the recording in progress.',
      group: 'File',
      shortcuts: ['mod+n'],
      keywords: 'record start stop microphone voice memo',
      enabled: () => app.recording.value || !app.recordBlocked.value,
      whyDisabled: readOnly,
      run: () => app.recordings.toggle(),
    },
    {
      id: 'record.pause',
      title: 'Pause Recording',
      description: 'Pause the recording in progress, or carry on with it.',
      group: 'File',
      shortcuts: ['mod+shift+p'],
      keywords: 'resume hold',
      enabled: () => app.recording.value,
      checked: () => app.recorder.state.value === 'paused',
      run: () => app.recordings.togglePause(),
    },
    // What a new recording records from (§5.5): only where the system audio can be had.
    ...(app.recorder.systemAudio
      ? RECORD_FROM.map(([source, title, what, keywords]): CommandSpec => ({
          id: `record.from.${source}`,
          title: `Record from ${title}`,
          description: `New recordings record ${what}.`,
          group: 'File',
          keywords,
          enabled: () => !app.recording.value,
          checked: () => app.settings.value.recordFrom === source,
          run: () => app.update({ recordFrom: source }),
        }))
      : []),
    // The desktop app and a plain browser open folders; the NAS server's page shows the server's folder (§18).
    ...(app.folders
      ? [
          {
            id: 'file.openFolder',
            title: 'Open Memo Folder…',
            description: 'Use another folder of memos. Some browsers can only read a folder you pick.',
            group: 'File',
            shortcuts: ['mod+o'],
            keywords: 'folder directory switch location',
            enabled: () => !app.recording.value,
            run: () => app.openFolder(),
          } satisfies CommandSpec,
        ]
      : []),
    ...(app.folders?.inBrowser
      ? [
          {
            id: 'file.useBrowser',
            title: 'Use Memos in This Browser',
            description: 'Go back to the memos kept in this browser’s own storage.',
            group: 'File',
            keywords: 'folder storage local private default',
            enabled: () => !app.recording.value && !app.library.value?.store.isPrivate,
            run: () => app.useDefaultFolder(),
          } satisfies CommandSpec,
        ]
      : []),
    // Only the desktop app syncs; the browser on the NAS works on its folder directly (§12).
    ...(app.sync
      ? [
          {
            id: 'file.syncNow',
            title: 'Sync Now',
            description: 'Sync the memo folder with the NAS server set in Settings.',
            group: 'File',
            shortcuts: ['mod+shift+y'],
            keywords: 'nas server upload download',
            enabled: () => app.sync!.ready.value,
            run: () => app.sync!.syncNow(),
          } satisfies CommandSpec,
        ]
      : []),
    {
      id: 'app.settings',
      title: 'Settings…',
      description: 'Theme, microphone and recording options for this device.',
      group: 'File',
      shortcuts: ['mod+,'],
      keywords: 'preferences options theme dark microphone input',
      run: () => app.toggle('settings'),
    },
    {
      id: 'file.trash',
      title: 'Recently Deleted…',
      description: 'Recover a deleted memo, or delete it for good. Memos in the trash go after 30 days.',
      group: 'File',
      shortcuts: [],
      keywords: 'trash bin recover restore deleted',
      enabled: () => !!app.library.value,
      whyDisabled: readOnly,
      run: () => app.toggle('trash'),
    },
    {
      id: 'folder.new',
      title: 'New Folder',
      description: 'Make a folder in the memo folder and name it.',
      group: 'File',
      shortcuts: ['mod+shift+n'],
      keywords: 'folder directory create add',
      enabled: () => !!app.library.value,
      whyDisabled: readOnly,
      run: () => app.sidebar.newFolder(),
    },
    {
      id: 'folder.rename',
      title: 'Rename Folder',
      description: 'Rename the folder shown in the sidebar.',
      group: 'File',
      shortcuts: [],
      keywords: 'folder name directory',
      enabled: () => inFolder() && !app.recording.value,
      whyDisabled: readOnly,
      run: () => app.sidebar.startRename(),
    },
    {
      id: 'folder.delete',
      title: 'Delete Folder…',
      description: 'Move the folder’s recordings to Recently Deleted and remove the folder.',
      group: 'File',
      shortcuts: [],
      keywords: 'folder remove trash directory',
      enabled: () => inFolder() && !app.recording.value,
      whyDisabled: readOnly,
      run: () => app.sidebar.askDelete(),
    },
    {
      id: 'edit.undo',
      title: 'Undo',
      description: 'Take back the last change: a rename, delete, trim, move or folder change.',
      group: 'Edit',
      shortcuts: ['mod+z'],
      keywords: 'revert back',
      enabled: () => app.edits.canUndo.value,
      whyDisabled: readOnly,
      run: () => app.edits.undo(),
    },
    {
      id: 'edit.redo',
      title: 'Redo',
      description: 'Do again what Undo took back.',
      group: 'Edit',
      shortcuts: ['mod+shift+z'],
      keywords: 'again',
      enabled: () => app.edits.canRedo.value,
      whyDisabled: readOnly,
      run: () => app.edits.redo(),
    },
    {
      id: 'edit.rename',
      title: 'Rename',
      description: 'Edit the selected memo’s title; its files take the new name.',
      group: 'Edit',
      shortcuts: ['enter'],
      keywords: 'title name',
      enabled: () => app.selectedMemo.value?.status === 'ok' && !app.recording.value,
      whyDisabled: readOnly,
      run: () => app.edits.startRename(),
    },
    {
      id: 'edit.trim',
      title: 'Trim…',
      description: 'Keep the part of the selected memo between two handles; Undo puts the rest back.',
      group: 'Edit',
      shortcuts: ['mod+t'],
      keywords: 'cut shorten crop',
      enabled: () => app.selectedMemo.value?.status === 'ok' && !app.recording.value,
      checked: () => !!app.edits.trim.value,
      whyDisabled: () => readOnly() ?? notWebm(),
      run: () => app.edits.startTrim(),
    },
    {
      id: 'edit.delete',
      title: 'Delete',
      description: 'Move the selected memo to Recently Deleted.',
      group: 'Edit',
      shortcuts: ['mod+backspace'],
      keywords: 'remove trash',
      enabled: () => !!app.selectedMemo.value,
      whyDisabled: readOnly,
      run: () => app.edits.delete(),
    },
    {
      id: 'edit.move',
      title: 'Move to Folder…',
      description: 'Move the selected memo’s files into another folder, or out to Unfiled.',
      group: 'Edit',
      shortcuts: ['mod+shift+m'],
      keywords: 'folder file organise organize',
      enabled: () => app.selectedMemo.value?.status === 'ok' && !app.recording.value,
      whyDisabled: readOnly,
      run: () => app.toggle('move'),
    },
    {
      id: 'edit.transcribe',
      title: 'Transcribe',
      description: 'Turn the selected memo’s speech into text with whisper.cpp, on this computer or the NAS.',
      group: 'Edit',
      shortcuts: ['mod+shift+t'],
      keywords: 'transcript text speech whisper words',
      enabled: () => {
        const memo = app.selectedMemo.value;
        return !!memo?.audioPath && !app.transcribing.busy(memo.key);
      },
      whyDisabled: readOnly,
      run: () => {
        const memo = app.selectedMemo.peek();
        if (memo) void app.transcribing.transcribe(memo.key);
      },
    },
    {
      id: 'edit.cancelTranscribe',
      title: 'Cancel Transcription',
      description: 'Stop transcribing the selected memo, or take it out of the queue.',
      group: 'Edit',
      keywords: 'stop transcript whisper',
      enabled: () => {
        const memo = app.selectedMemo.value;
        return !!memo && app.transcribing.busy(memo.key);
      },
      run: () => {
        const memo = app.selectedMemo.peek();
        if (memo) app.transcribing.cancel(memo.key);
      },
    },
    {
      id: 'edit.deleteTranscript',
      title: 'Delete Transcript',
      description: 'Remove the selected memo’s transcript; Undo puts it back.',
      group: 'Edit',
      keywords: 'remove transcript text',
      enabled: () => !!app.selectedMemo.value?.meta?.transcript && !app.recording.value,
      whyDisabled: readOnly,
      run: () => {
        const memo = app.selectedMemo.peek();
        if (memo) void app.transcribing.deleteTranscript(memo.key);
      },
    },
    {
      id: 'edit.find',
      title: 'Find',
      description: 'Search the recordings shown by title and transcript; every word must match.',
      group: 'Edit',
      shortcuts: ['mod+f'],
      keywords: 'search filter look',
      enabled: () => !!app.library.value,
      run: () => {
        const box = document.querySelector<HTMLInputElement>('.vx-search');
        box?.focus();
        box?.select();
      },
    },
    {
      id: 'playback.toggle',
      title: 'Play / Pause',
      description: 'Play or pause the selected memo; while recording, stop and save.',
      group: 'Playback',
      shortcuts: ['space'],
      keywords: 'listen start',
      enabled: () => app.recording.value || hasAudio() || app.sidebar.visible.value.length > 0,
      run: () => app.playPause(),
    },
    {
      id: 'playback.back',
      title: 'Back 15 Seconds',
      description: 'Jump back 15 seconds in the memo.',
      group: 'Playback',
      shortcuts: ['left'],
      keywords: 'rewind skip',
      enabled: () => !!app.player.current.value,
      run: () => app.skip(-1),
    },
    {
      id: 'playback.forward',
      title: 'Forward 15 Seconds',
      description: 'Jump forward 15 seconds in the memo.',
      group: 'Playback',
      shortcuts: ['right'],
      keywords: 'skip ahead',
      enabled: () => !!app.player.current.value,
      run: () => app.skip(1),
    },
    {
      id: 'playback.slower',
      title: 'Slower',
      description: 'Play at the next slower speed.',
      group: 'Playback',
      shortcuts: ['['],
      keywords: 'speed rate',
      enabled: () => app.settings.value.speed > 0.5,
      run: () => app.changeSpeed(-1),
    },
    {
      id: 'playback.faster',
      title: 'Faster',
      description: 'Play at the next faster speed.',
      group: 'Playback',
      shortcuts: [']'],
      keywords: 'speed rate',
      enabled: () => app.settings.value.speed < 2,
      run: () => app.changeSpeed(1),
    },
    {
      id: 'playback.skipSilence',
      title: 'Skip Silence',
      description: 'Jump over long quiet stretches while playing.',
      group: 'Playback',
      shortcuts: ['mod+shift+k'],
      keywords: 'pause quiet gap faster',
      checked: () => app.settings.value.skipSilence,
      run: () => {
        const on = !app.settings.peek().skipSilence;
        app.update({ skipSilence: on });
        app.player.setSkipSilence(on);
        app.announcement.value = on ? 'Skip Silence on.' : 'Skip Silence off.';
      },
    },
    {
      id: 'view.sidebar',
      title: 'Show Sidebar',
      description: 'Show or hide the folders beside the list.',
      group: 'View',
      shortcuts: ['mod+shift+s'],
      keywords: 'folders panel hide',
      checked: () => app.settings.value.sidebar,
      run: () => app.update({ sidebar: !app.settings.peek().sidebar }),
    },
    {
      id: 'list.next',
      title: 'Next Memo',
      description: 'Select the memo below.',
      group: 'View',
      shortcuts: ['down'],
      keysOnly: true,
      enabled: () => app.sidebar.visible.value.length > 0,
      run: () => app.moveSelection(1),
    },
    {
      id: 'list.previous',
      title: 'Previous Memo',
      description: 'Select the memo above.',
      group: 'View',
      shortcuts: ['up'],
      keysOnly: true,
      enabled: () => app.sidebar.visible.value.length > 0,
      run: () => app.moveSelection(-1),
    },
    {
      id: 'help.commands',
      title: 'Command Menu',
      description: 'Find and run any command by name.',
      group: 'Help',
      shortcuts: ['mod+k'],
      keywords: 'palette search actions',
      global: true,
      run: () => app.toggle('commands'),
    },
    {
      id: 'help.shortcuts',
      title: 'Keyboard Shortcuts',
      description: 'Show every keyboard shortcut.',
      group: 'Help',
      shortcuts: ['mod+/'],
      keywords: 'keys help cheat sheet',
      global: true,
      run: () => app.toggle('shortcuts'),
    },
  ];
  const catalog = new CommandCatalog(specs);
  // With a dialog open only that dialog's own command runs, so its shortcut closes it.
  catalog.gate = (c) => {
    if (app.folderPrompt.peek() || app.recovery.leftover.peek()) return false;
    // The trim view: play within it, or close it again.
    if (app.edits.trim.peek() && app.dialog.peek() === null) return TRIM_COMMANDS.has(c.id);
    const open = app.dialog.peek();
    return open === null || DIALOG_COMMAND[open] === c.id;
  };
  return catalog;
}
