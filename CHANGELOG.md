# Changelog

## Unreleased

### Added

- Record voice memos from the microphone with ⌘N, pause and resume with ⇧⌘P, and see the time and input level in the toolbar.
- Memos are saved as Opus in WebM (MP4 in Safari) with a JSON file beside it, named by date, time and title. Recordings under half a second are dropped.
- The memo list, newest first, with dates, lengths and waveforms; ↓ and ↑ move the selection.
- The player: Space plays and pauses, ← and → skip 15 seconds, [ and ] set the speed, and the waveform is the scrubber.
- The command menu (⌘K), the Keyboard Shortcuts window (⌘/) and Settings (⌘,) with the theme, the microphone and its processing.
- The desktop app: a memo folder (Documents/Voxlet by default), the native menu bar and the macOS microphone prompt.
- Unfinished recordings are kept as they are recorded and offered back after a crash; a lost microphone or sleep stops and saves the recording.
- Rename in place, delete to Recently Deleted (kept 30 days), undo and redo with ⌘Z and ⇧⌘Z, and a choice when another app changed a memo meanwhile.
- Trim WebM memos without re-encoding (⌘T); the old audio goes to Recently Deleted.
- Folders in a sidebar (⇧⌘S): new, rename, delete, and Move to Folder (⇧⌘M or drag). ⌘F searches titles and transcripts.
- Skip silence while playing, and the live waveform while recording.
- The NAS server and its Docker image: the web client and the memo folder for every browser on your network.
- Sync between the desktop app's folder and a NAS server.
- Transcription with whisper.cpp in the desktop app and on the NAS server, with search words marked in the text.
- The `voxlet` command: list, show, search, rename, move, delete, recover, trim, transcribe and import.
- The app icon.
