# Voxlet glossary

Voxlet records voice memos and keeps each **Memo** as plain files in a **Memo folder**, shown in a browser, a desktop app or from a **NAS server**.

## Language

### Memos and their files

**Memo**: One recording: its audio file plus the files beside it that share its **Base name**. _Avoid_: recording (except for the act of recording), note, clip, file

**Memo folder**: The folder the user picks, holding every **Memo** directly or in one level of **Folders**. The "root" in the spec and the code. _Avoid_: library, vault, notebook

**Default folder**: The **Memo folder** the desktop app's first start offers to make: Voxlet at the root of iCloud Drive on a Mac with iCloud Drive, Voxlet in Documents elsewhere. _Avoid_: home folder, library

**Folder**: One subfolder of the **Memo folder**, shown in the sidebar. _Avoid_: category, album, tag

**Unfiled**: The **Memos** directly in the **Memo folder**, in no **Folder**. _Avoid_: root (in the interface), inbox

**All Recordings**: The sidebar view of every **Memo** in the **Memo folder**, in every **Folder** and **Unfiled**. _Avoid_: library, everything

**Base name**: The name a **Memo**'s files share: the start date and time, then the **Title**, as in `2026-11-19 1432 Grocery list`. _Avoid_: filename, stem

**Title**: The name the user gives a **Memo**; renaming it renames the files. _Avoid_: name, label

**Details**: The `.json` file beside a **Memo**'s audio, holding its id, **Title**, start time, length, **Peaks** and what the **Transcript** came from. "Metadata" in the code. _Avoid_: sidecar, info file

**Peaks**: The 400 levels across a **Memo** that draw its waveform in the list and the player. _Avoid_: thumbnail, samples

**Transcript**: The text of a **Memo**, made by whisper.cpp and saved as a `.txt` file beside it. _Avoid_: caption, subtitles, notes

**Source**: What a recording records: **Microphone**, **System Audio** (what the computer plays) or both mixed, chosen with **Record from**. `RecordingSource` in the code. _Avoid_: input, device

**Trim**: Cutting a **Memo**'s audio down to a start and an end; the old audio goes to **Recently Deleted**. _Avoid_: crop, cut, clip

**Recently Deleted**: Where deleted **Memos** wait 30 days before they go for good, kept in `.voxlet/trash/`. "Trash" in the code. _Avoid_: bin, deleted items

### Saving

**Store**: What the window reads and writes **Memos** through: in memory, the browser's private folder, the **NAS server**, or the desktop app's **Memo folder**. _Avoid_: backend, provider, database

**Version**: A SHA-256 of a file's bytes, read with the file and sent back with each write. _Avoid_: revision, etag, hash (in the interface)

**Conflict**: A write whose **Version** no longer matches the file on disk, or a **Memo** that changed on both sides since the last **Sync**. The user settles it with **Keep Both**, **Keep Mine** or **Use Theirs**. _Avoid_: merge, clash

**Recording spool**: The parts of a recording in progress, written into `.voxlet/recording/` as they arrive, so a crash keeps them for **Recovery**. _Avoid_: buffer, temp recording

**Recovery**: Saving or discarding a recording that didn't finish, offered when the app starts. _Avoid_: restore, undelete

### Around the app

**Notice**: A one-line message in the status bar. _Avoid_: toast, alert, snackbar

**Command**: One entry in the command catalog, run from a key, **⌘K**, a menu or a button. _Avoid_: action

**NAS server**: Voxlet's own server, serving the web version and a file API over one **Memo folder** on a NAS or any machine. _Avoid_: backend, cloud

**Sync**: Keeping the desktop app's **Memo folder** in step with a **NAS server**, matching **Memos** by id. _Avoid_: backup, mirror

## Relationships

- A **Memo folder** holds many **Folders**, one level deep, and the **Unfiled** **Memos**.
- A **Memo** belongs to one **Folder** or to **Unfiled** at a time.
- A **Memo** has one audio file and one **Details** file, and at most one **Transcript**, all named by its **Base name**.
- Every write carries the **Version** it last read; a mismatch is a **Conflict**.
- A **Recording spool** becomes a **Memo** when the recording stops, or through **Recovery** after a crash.

## Flagged ambiguities

- "Recording" meant both the act of recording and the saved result. Resolved: the saved result is a **Memo**; "recording" is only the act, as in **New Recording**.
- "Folder" meant both the **Memo folder** and a **Folder** inside it. Resolved: the one the user picks is the **Memo folder**; a plain **Folder** is always one inside it.
