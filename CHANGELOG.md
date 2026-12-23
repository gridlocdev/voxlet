# Changelog

## 2.0.0 (2026-12-22)

### Before you update

- **The Mac app now needs macOS 15.4 or later.** It was macOS 13. On an older macOS, stay on Voxlet 1.1.0.
- **On Windows, uninstall the old version before you install this one.** The new installer doesn't replace it, so you would end up with two copies of Voxlet. Uninstalling the old one keeps your settings and files.
- **Recordings on a Mac are about twice as large.** This is for the same sound, in the desktop app and in Safari. They are still Opus in WebM.
- **Recording in Safari needs Safari 18.4 or later.** Older versions recorded `.m4a`, which Voxlet no longer makes. The `.m4a` memos you already have still play, but they can't be trimmed.
- **On Linux, the AppImage needs Ubuntu 22.04 or a system at least as new.**
- If you build the desktop app yourself, you now need [Rust](https://rustup.rs) 1.94 or newer and [what Tauri needs on your system](https://tauri.app/start/prerequisites/).

### What's new

- **Record what your computer plays.** In the desktop app on macOS and Windows, the **Record from…** dropdown beside the record button chooses **Microphone**, **System Audio** or **Microphone + System Audio**. Record a video's sound, or both sides of a call mixed into one memo, in stereo and at a higher quality than voice memos. The same choice is in Settings, the File menu and ⌘K. macOS asks once for permission, and if it was refused, **Open Privacy Settings** goes straight to the setting. Windows asks which screen to share.
- **See what a memo was recorded from.** It's now in each memo's details.
- **Find out what a key does.** In the **Keyboard Shortcuts** window (**⌘/**, or **Ctrl+/** on Windows and Linux), **Press a Shortcut…** shows which command any key you press runs, or that it runs none, without running it. **Esc** or **Stop** ends it, and so do 30 seconds without a key.

### Improvements

- **A much smaller desktop app.** It runs on your system's own web view (WebKit on macOS and Linux, WebView2 on Windows) instead of bringing a browser of its own, so the download is less than a twentieth of the size and it uses less memory. Your memo folder, settings and zoom carry over the first time it starts.
- **New memo folders go in iCloud Drive.** On a Mac with iCloud Drive turned on, the desktop app's first start now offers **Use iCloud Drive/Voxlet**, a Voxlet folder at the top of iCloud Drive, instead of Documents/Voxlet. Windows, Linux and Macs without iCloud Drive still get Documents/Voxlet. A folder you already use stays where it is.
- **⌘↩ presses a dialog's main button.** In any dialog, **⌘↩** (**Ctrl+Enter** on Windows and Linux) does what clicking its main button does, from any field: **Done** in Settings and Recently Deleted, **Open** and the rest. A button that is greyed out stays that way, and ⌘↩ never presses one that deletes.
- **You can always see where the keyboard is.** One focus ring in the accent colour marks it, in light and dark, instead of the browser's own. In the memo list the ring moves with the selection, and after a dialog or menu closes the keyboard is back on the selected row, even if that row changed while it was open. In menus the pointer and the arrow keys move the same highlight, and the sidebar and the **Appearance** choice in Settings take the arrow keys too.
- **The command menu finds the right command sooner.** Commands with a word that starts with what you type come first, so "tr" finds **Trim…** and **Transcribe** instead of **Undo** or **Delete Folder…**.
- **Open a memo's menu from the keyboard.** Press **⇧F10** or the menu key. **Trim…** is off for memos that aren't WebM, and the menu and ⌘K say why.
- **Your microphone is remembered by its name** in the desktop app on a Mac.
- **Settings fits on a phone**, with each label above its control. In the browser, Settings no longer shows the transcription tool paths, which only the desktop app can use.
- **Clearer words.** The status bar labels the folder name ("Folder: Voxlet"), Recently Deleted says memos go for good after 30 days, the Move to Folder list says when you have no folders yet, and an empty list on a touch screen points to the record button.
- **Controls match the theme.** Dropdowns, checkboxes and scrollbars have Voxlet's own look in light and dark.
- **If you build Voxlet yourself**, `just install-desktop` asks to quit a running Voxlet (a recording in progress is saved), installs, and opens it again.

### Bugs fixed

- A recording cut off by a crash is offered back within seconds, even when Voxlet starts again at once. It used to wait for the next start.
- Safari keeps the end of every recording. It could drop up to the last second, about one time in twelve.
- Recordings made in Safari sound as clear as those made in Chrome.
- In Safari, **Tab** reaches every button, and a clicked button takes the keyboard.
- In Safari, a memo with an accent in its name no longer shows as two, and a memo trimmed right after it was recorded shows its new length.
- **Recently Deleted**, opened right after deleting a memo, now always lists that memo.
- On Windows, the command line and the NAS server find `whisper-cli.exe` and `ffmpeg.exe` on your PATH for transcription. They used to say both were missing.
- Two copies of Voxlet (the desktop app, the NAS server or the command line) can no longer write the same memo at once just after one of them crashed while saving it.
- Placeholder text in the dark theme is dimmed in Safari, as it is in Chrome.

## 1.1.0 (2026-11-22)

### What's new

- **Open a folder of memos in any browser.** **Open Memo Folder…** (**⌘O**) now works in the browser too. In Chrome and Edge you can record and edit in the folder you pick. Firefox and Safari can only read a folder, so Voxlet opens it read-only: you can list, play, skip and search its memos, and the commands that would change it are turned off and say why. You pick the folder again on each visit.
- **Go back to the memos in the browser.** **Use Memos in This Browser** in the command menu (**⌘K**) closes the folder and shows the memos kept in the browser's own storage, which is still where Voxlet starts.

### Download

- **macOS:** `Voxlet-1.1.0-mac-arm64.dmg` for Apple silicon or `Voxlet-1.1.0-mac-x64.dmg` for Intel. Drag Voxlet to Applications. The build isn't notarized by Apple, so the first time macOS won't open it: choose **Open Anyway** in System Settings → Privacy & Security.
- **Windows:** the installer, `Voxlet-1.1.0-win-x64.exe`.
- **Linux:** `Voxlet-1.1.0-linux-x86_64.AppImage`. Make it executable and run it: `chmod +x Voxlet-1.1.0-linux-x86_64.AppImage && ./Voxlet-1.1.0-linux-x86_64.AppImage`.
- **In the browser:** [gridloc.dev/apps/voxlet](https://gridloc.dev/apps/voxlet/), keeping memos in that browser's own storage.

**Full Changelog**: https://github.com/gridlocdev/voxlet/compare/v1.0.0...v1.1.0

## 1.0.0 (2026-11-22)

The first release of Voxlet, a voice memo recorder for macOS, Windows, Linux and the browser. Each memo is an ordinary audio file that any other app can open, and the desktop app keeps them in a folder you choose.

### What's new

- **Record with one key.** **⌘N** starts and stops a recording, **⇧⌘P** pauses it, and the toolbar shows the time and the input level as you go.
- **Ordinary audio files.** Each memo is an Opus file in WebM (MP4 in Safari) with a small `.json` file beside it, named by its date, time and title. Recordings under half a second are dropped.
- **Recordings that survive a crash.** A recording is kept on disk as it's made and offered back after a crash. If the microphone goes away, or the computer sleeps while the desktop app records, Voxlet stops and saves what it has.
- **A list you drive from the keyboard.** Memos are newest first with their dates, lengths and waveforms, and **↓** and **↑** move through them.
- **A player that skips the quiet parts.** **Space** plays and pauses, **←** and **→** skip 15 seconds, and **[** and **]** change the speed from 0.5× to 2×. Drag along the waveform to move through a memo, or turn on **Skip Silence** to jump over the pauses.
- **Trim without losing quality.** **⌘T** cuts a WebM memo to the part you want without re-encoding it. The old audio goes to **Recently Deleted**.
- **Folders and search.** Make folders in the sidebar, and move memos by dragging or with **⇧⌘M**. **⌘F** searches titles and transcripts.
- **Safe deletes and undo.** Deleted memos stay in **Recently Deleted** for 30 days, and **⌘Z** undoes renames, trims, moves and deletes. If another app changed a memo meanwhile, you choose which version to keep.
- **Transcription on your own machines.** **⇧⌘T** turns a memo into text with whisper.cpp, in the desktop app or on the NAS server, and search marks your words in it. You install whisper.cpp, ffmpeg and a model yourself; see [Transcription](https://github.com/gridlocdev/voxlet/blob/v1.0.0/docs/guides/transcription.md).
- **Your memos on a NAS.** A server, with a Docker image you build from the source, opens Voxlet and your memo folder in any browser on your network, and the desktop app can keep its folder in sync with it. Browsers only record from another machine over HTTPS; see [Voxlet on a NAS](https://github.com/gridlocdev/voxlet/blob/v1.0.0/docs/guides/nas.md).
- **Every command from the keyboard.** **⌘K** finds and runs any command, **⌘/** lists the shortcuts, and **⌘,** opens Settings for the theme, the microphone and its processing.
- **The `voxlet` command.** List, search, rename, move, trim, transcribe and import memos from a terminal. You build it from the source; see [The voxlet command](https://github.com/gridlocdev/voxlet/blob/v1.0.0/docs/guides/cli.md).

### Download

- **macOS:** `Voxlet-1.0.0-mac-arm64.dmg` for Apple silicon or `Voxlet-1.0.0-mac-x64.dmg` for Intel. Drag Voxlet to Applications. The build isn't notarized by Apple, so the first time macOS won't open it: choose **Open Anyway** in System Settings → Privacy & Security.
- **Windows:** the installer, `Voxlet-1.0.0-win-x64.exe`.
- **Linux:** `Voxlet-1.0.0-linux-x86_64.AppImage`. Make it executable and run it: `chmod +x Voxlet-1.0.0-linux-x86_64.AppImage && ./Voxlet-1.0.0-linux-x86_64.AppImage`.
- **In the browser:** [gridloc.dev/apps/voxlet](https://gridloc.dev/apps/voxlet/), keeping memos in that browser's own storage.

**Full Changelog**: https://github.com/gridlocdev/voxlet/commits/v1.0.0
