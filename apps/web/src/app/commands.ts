/**
 * Every command in the app (PRD §17). The keyboard, ⌘K, the menu bar, toolbar buttons, the Keyboard Shortcuts
 * window and docs/controls.md all come from this list.
 */
import { CommandCatalog, type CommandSpec } from '@voxlet/ui';
import type { AppController, DialogKind } from './controller.ts';

/** The command that opens each dialog: with that dialog open, its own shortcut still closes it. */
const DIALOG_COMMAND: Readonly<Record<DialogKind, string>> = {
  commands: 'help.commands',
  shortcuts: 'help.shortcuts',
  settings: 'app.settings',
};

export function buildCommands(app: AppController): CommandCatalog {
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
      run: () => app.toggleRecording(),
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
      run: () => app.togglePause(),
    },
    // Only the desktop app opens folders on disk; the browser keeps its memos in its own storage.
    ...(app.folders
      ? [
          {
            id: 'file.openFolder',
            title: 'Open Memo Folder…',
            description: 'Use another folder of memos.',
            group: 'File',
            shortcuts: ['mod+o'],
            keywords: 'folder directory switch location',
            enabled: () => !app.recording.value,
            run: () => app.openFolder(),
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
      id: 'playback.toggle',
      title: 'Play / Pause',
      description: 'Play or pause the selected memo; while recording, stop and save.',
      group: 'Playback',
      shortcuts: ['space'],
      keywords: 'listen start',
      enabled: () => app.recording.value || hasAudio() || app.memos.value.length > 0,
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
      id: 'list.next',
      title: 'Next Memo',
      description: 'Select the memo below.',
      group: 'View',
      shortcuts: ['down'],
      keysOnly: true,
      enabled: () => app.memos.value.length > 0,
      run: () => app.moveSelection(1),
    },
    {
      id: 'list.previous',
      title: 'Previous Memo',
      description: 'Select the memo above.',
      group: 'View',
      shortcuts: ['up'],
      keysOnly: true,
      enabled: () => app.memos.value.length > 0,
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
    const open = app.dialog.peek();
    return open === null || DIALOG_COMMAND[open] === c.id;
  };
  return catalog;
}
