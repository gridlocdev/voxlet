# Features

What Voxlet does today, the way you'd name it. Each section has browser scenarios in `e2e/` that check it.

## Recording

Press **⌘N** or the red button to record from the microphone, and again to stop. The toolbar shows the time and the input level while it records; **⇧⌘P** pauses. A recording is saved as an Opus WebM file (MP4 in Safari) with a small `.json` file beside it, named by its date, time and title. Recordings shorter than half a second are dropped.

In the desktop app on macOS 14.2 or later and on Windows, **Record from…**, the dropdown beside the record button, chooses what a recording records: **Microphone**, **System Audio** (what the computer plays, such as a video) or **Microphone + System Audio** (both mixed together, for a call). The ⌘K commands **Record from Microphone**, **Record from System Audio** and **Record from Microphone + System Audio** change the same setting, as does **Record from** in Settings. The choice can't change during a recording. The first time you record both, Voxlet reminds you to use headphones, so the other side isn't recorded twice. If the system audio stops during a recording, Voxlet stops and saves what it has.

## The memo list

Every memo in the folder, newest first, with its title, date, length and waveform. **↓** and **↑** move the selection. Memos added by another app or device show up within 15 seconds, or when the window comes back to the front.

## Playback

The selected memo loads into the player. **Space** plays and pauses, **←** and **→** skip 15 seconds, and **[** and **]** change the speed from 0.5× to 2×. **⇧⌘K**, or the Skip Silence button, jumps over quiet stretches longer than 0.7 seconds while playing. The waveform is the scrubber.

## Editing memos

**Enter**, or a double-click on a title, renames a memo in place; its files take the new name. Right-clicking a row, or pressing **⇧F10** or the menu key on it, opens a menu of what you can do with it. **⌘⌫** moves it to Recently Deleted (in the sidebar), where it stays 30 days and can be recovered. **⌘T** trims a WebM memo: drag the start and end handles, play between them, then Trim; the old audio goes to Recently Deleted. **⌘Z** and **⇧⌘Z** undo and redo renames, deletes, trims, moves and folder changes. If another app changed a memo since Voxlet read it, Voxlet asks before writing: keep both, keep yours, or use theirs.

## Folders and search

The sidebar (**⇧⌘S** hides it) lists All Recordings, Unfiled, your folders and Recently Deleted. **⇧⌘N** makes a folder and lets you name it; double-click a folder to rename it, or delete it from ⌘K (its memos go to Recently Deleted). **⇧⌘M**, or dragging a memo onto a folder, moves its files there; type a name no folder has in **⇧⌘M** to make that folder and move the memo into it. New recordings go into the folder shown. **⌘F** searches the list shown by title and transcript: every word must match, whatever the case or accents, and **Esc** clears it. Undo covers moves and folder changes.

## Transcription

**⇧⌘T** transcribes the selected memo with whisper.cpp, on your computer in the desktop app or on the NAS server; nothing leaves your machines. The row shows how far along it is, the text shows under the player with search words marked, and the transcript is saved beside the memo as a `.txt` file. **Delete Transcript** removes it (undoable), and Settings can transcribe each new recording automatically. You install whisper.cpp, ffmpeg and a model yourself; see [the transcription guide](guides/transcription.md).

## Command menu and shortcuts

**⌘K** finds and runs any command by name. **⌘/** shows every shortcut; in that window, **Press a Shortcut…** tells you which command a key runs (or that it runs none) without running it, until you press **Esc** or **Stop**, or for 30 seconds press nothing. **⌘,** opens Settings: the theme, the microphone and its processing.

## Keyboard focus

The keyboard is always somewhere you can see: one ring in the accent colour marks it, in light and dark, and the browser's own focus ring never shows. In the memo list the selected row is the list's one **Tab** stop, and the keyboard moves with the selection, whether you use the arrows, click, undo or run a command. The ring shows while you use the keyboard; a click selects without one. The sidebar's places, menus and the **Appearance** choice in Settings work the same way: one **Tab** stop, and the arrow keys move the choice. A menu's highlighted item wears the ring too, and so does a dialog when you click its empty space. When a dialog or menu closes, the keyboard goes back to the selected row, even if the selection changed while it was open.

## Memo folders in the browser

In a browser, Voxlet keeps memos in the browser's own storage until you pick a folder. **Open Memo Folder** (**⌘O**) opens a folder on disk: in Chrome and Edge you can record and edit there as usual. Firefox and Safari can only read a folder you pick, so Voxlet opens it read-only: you can list, play, skip, change the speed and search its memos, and every command that would change it is off, with the reason shown in ⌘K and on the record button. You pick the folder again on each visit. **Use Memos in This Browser** goes back to the browser's own storage. To record into a folder from Firefox or Safari, use the desktop app or the NAS server.

## NAS server

Run Voxlet on a NAS (Docker, or `node` on any machine) and open it from any browser on your network: it shows, plays, records, renames, trims and files the memos in the NAS's folder. The page asks for the server's token once. Recording from another machine needs HTTPS; see [the NAS guide](guides/nas.md).

## Desktop app

The desktop app keeps memos in a folder you choose (iCloud Drive/Voxlet by default on a Mac with iCloud Drive, Documents/Voxlet elsewhere) and asks macOS for the microphone the first time you record. Set a NAS server's address and token in Settings and it keeps the folder in step with the NAS: on start, two seconds after each change, every minute and from **Sync Now** (**⇧⌘Y**). When a memo changed on both sides it asks which to keep, and **Keep Both** is the default.
