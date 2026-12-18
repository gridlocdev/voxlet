# Voxlet — product requirements

Voxlet records voice memos for one person and keeps them as plain audio files in a folder, with a small metadata file beside each one. It runs as a desktop app (Tauri), in the browser, from a self-hosted NAS server, and as a `voxlet` command line, all on the same engine. The desktop app keeps its own folder and syncs it with the NAS server. Transcription is optional and runs locally through whisper.cpp. Code cites this document as `PRD §n`.

## §1 Goals

1. Start recording in one keystroke or click, from a cold start, and never lose a recording, even if the app crashes or the machine sleeps mid-memo.
2. Find a memo fast: a list newest first, folders, and search over titles and transcripts.
3. Play, scrub, speed up and skip silence; trim the start and end; rename.
4. Keep memos as ordinary files any player opens, with metadata in readable JSON beside them.
5. Sync the desktop folder with the NAS without silently overwriting anything.
6. Transcribe locally on request. No audio ever leaves the user's machines.

## §2 Non-goals for 1.0

- Accounts, sharing, multiple users on one server.
- Editing inside a memo (cutting out the middle, replacing a range, enhance-recording noise removal). Trim keeps one range (§7).
- Cloud transcription, translation, summaries.
- iOS app (a later release, on the Capacitor pattern the sibling apps use).
- Nested folders: one level only (§3.1).
- Recording from two microphones at once, stereo recording, input gain control. (Microphone plus system audio on desktop came in 1.2, §5.5.)

## §3 Data

### §3.1 The memo folder

- The user picks one folder (the root). Memos live directly in the root (shown in the sidebar as **Unfiled**) or in one level of subfolders (each is a Voxlet folder). Deeper subfolders and folders whose names start with `.` are ignored.
- A memo is a group of files sharing one base name:
  - `<base>.webm`: the audio (§4). Also accepted on reading: `.m4a`, `.ogg`, `.mp3`, `.wav` (Safari recordings and imports).
  - `<base>.json`: the metadata (§3.2). Required for Voxlet to list the memo; an audio file without one gets one on the next scan (§3.4).
  - `<base>.txt`: the transcript, UTF-8 plain text, one paragraph per segment. Absent until transcribed.
- The base name is `<YYYY-MM-DD HHmm> <title>`, the date and time the recording started, in local time, then the title. Characters not allowed in file names (`/ \ : * ? " < > |` and control characters) become `-`; the title part is cut to 80 characters and 150 UTF-8 bytes (decomposed, as macOS may store it), so a name with a number and a trash suffix stays under the 255-byte limit; ` 2`, ` 3`… are added when the base is taken in that folder (a base counts as taken whatever its case or Unicode form, since disks like APFS treat those as the same name; folder names, the trash and the CLI's title lookup go by the same rule).
- A new memo's title is `New Recording`, numbered like Voice Memos when that title is in use (`New Recording 2`).
- Renaming a memo renames its files together (§8.2). Moving it to a folder moves them together (§11).
- `.voxlet/` in the root holds `settings.json` (§14), `trash/` (§9), `sync.json` (desktop only, §12) and `recording/` (in-progress recordings, §5.4).

### §3.2 The metadata file

```json
{
  "voxlet": 1,
  "id": "m_20261119T143201Z_a3f9c2",
  "title": "Grocery list",
  "created": "2026-11-19T14:32:01.512Z",
  "durationMs": 48210,
  "audio": "2026-11-19 1432 Grocery list.webm",
  "mime": "audio/webm;codecs=opus",
  "peaks": "base64…",
  "transcript": {
    "engine": "whisper.cpp",
    "model": "ggml-large-v3-turbo",
    "language": "en",
    "at": "2026-11-19T14:40:00.000Z"
  },
  "modified": "2026-11-19T14:40:00.000Z"
}
```

- `id` never changes; it identifies the memo across renames, moves and devices (§12). Made from the start time (UTC) and 6 random hex digits.
- `audio` names the audio file in the same folder; a rename updates it.
- `created` and `modified` are UTC. One written with an offset (`2026-11-19T15:32:01+01:00`) is read as the same instant and written back in UTC.
- `peaks`: 400 unsigned bytes, base64, the peak level of each 1/400 of the memo, for the list's waveform and the scrubber (§6.3), computed when recording stops and after a trim.
- `transcript` is present only when `<base>.txt` exists and Voxlet wrote it.
- Unknown keys are kept and written back. A `.json` that isn't valid JSON or has no `id` is never written; the memo shows greyed with "Can't read <file>", plays if the audio is there, and can't be renamed, trimmed or moved.
- Written with 2-space indentation and a trailing newline.

### §3.3 Versions and atomic writes

- Every read returns a version per file: SHA-256 of its bytes. Every write sends the version last read; a different version on disk fails with a conflict (§10).
- Writes go to a temp file beside the target (`.<name>.<12 hex>.tmp`), are flushed and renamed over it. A new file is hard-linked to its name instead, which the disk refuses when anything has that name by then, so a file another program made in the meantime is never replaced (where the disk can't hard-link, it checks and renames). Listing a folder deletes temp files older than an hour, which only a crash mid-save leaves. A memo's files change in a fixed order so a crash leaves a listable memo: audio first, then `.txt`, then `.json` last (the `.json` names the audio it belongs to).
- Desktop, NAS server and CLI hold `.<base>.lock` beside the memo while checking versions and writing, touching it every 2.5 s while they hold it; a lock older than 10 s is taken over. Takeovers go one at a time behind `.<base>.takeover.lock`, which removes the lock only if it is still the stale one, so of several saves taking it over only one gets it.

### §3.4 Scanning

- On start, on window focus and every 15 s while in front, the folder is scanned. New memos appear; memos removed elsewhere disappear with "<title> was removed from the folder." Changed metadata or transcripts are taken as they are when nothing is unsaved for that memo.
- An audio file with no `.json` gets one: title from the file name (minus a leading `YYYY-MM-DD HHmm `), `created` from the leading date or else the file's modified time, duration and peaks from decoding it. This is how memos copied in from elsewhere (or exported from Voice Memos as `.m4a`) are adopted.
- A `.json` whose audio is missing shows greyed with "Audio missing"; it can be deleted.

## §4 Audio format

- Recorded as Opus in WebM, mono, 48 kHz, 48 kbit/s (`audio/webm;codecs=opus`, about 0.35 MB per minute), through `MediaRecorder` in Chromium. A recording with system audio in it is stereo at 128 kbit/s instead (about 1 MB per minute, §5.5).
- Chromium writes WebM with no duration and no cues. When recording stops, the engine rewrites the Segment `Info` with the real `Duration` and adds a `Cues` element, so every player shows the length and can seek. Pure TypeScript EBML code in `packages/core`, tested on generated files.
- WebKit (Safari, and the desktop app on a Mac) records the same type, but packs its Opus in frames of 2.5 ms where Chromium's are 60 ms, which takes more bits for the same sound. There Voxlet asks for 64 kbit/s, or 160 kbit/s with system audio, which comes to about 0.7 and 1.4 MB per minute. The name, type and everything that reads the file stay the same.
- A chunk is asked for every second with `requestData`, never while another is on its way, and a recording stops only once the last one is here. With `start(1000)` WebKit loses up to the last second of a recording that stops while it hands over a chunk.
- Voxlet records nothing but WebM Opus. Where `MediaRecorder` can't record it (Safari before 18.4), recording says "This browser can't record audio." Memos in other formats, such as `.m4a` from Voice Memos or from Voxlet versions that recorded MP4 in older Safari, play, rename, move, sync and transcribe, but **Trim** is disabled with "Trim works on WebM memos." (§7).
- Microphone input uses `echoCancellation: false`, `noiseSuppression: false`, `autoGainControl: true` (Settings can turn each on, §14).

## §5 Recording

### §5.1 Starting and stopping

- **New Recording** (⌘N, the red button in the toolbar, `R` when the list has focus) starts at once into the selected folder, or Unfiled when **All Recordings** is selected. A memo row appears at the top with a live waveform and a running time.
- **Stop** (⌘N again, the button, or Space while recording) ends it and saves. **Pause**/**Resume** (⌘⇧P) pause it; the time stops.
- Only one recording at a time per window. Starting while playing stops playback.
- A recording that ends shorter than 0.5 s is discarded with "Recording too short."
- Maximum length 4 hours; at 4 hours it stops and saves with "Stopped at the 4-hour limit."

### §5.2 Microphone permission

- Browser and NAS: `getUserMedia({ audio })`. Browsers only allow it on `https:` or `localhost`. A NAS page served over plain `http:` from another host shows the record button disabled with "Recording needs HTTPS. Put the NAS server behind a reverse proxy with a certificate (see docs/guides/nas.md)."; listing and playback still work.
- Denied in the browser: notice "Voxlet can't use the microphone. Allow it in the browser's site settings."
- Desktop (macOS): the app's `Info.plist` carries `NSMicrophoneUsageDescription` ("Voxlet records voice memos from your microphone."), and signed builds carry the `com.apple.security.device.audio-input` entitlement. The first **New Recording** asks macOS from the app (`AVCaptureDevice`); the web view's own question is answered by the app, for its own page and the microphone only. Denied or restricted: notice "Voxlet can't use the microphone." with **Open Privacy Settings** (opens `x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone`).
- Desktop permission handler: the renderer's session grants `media` only for audio, only to the app's own origin; every other permission request is denied.
- Windows and Linux: Chromium's own prompt rules; no extra step.

### §5.3 Input device

- Settings lists inputs by label (`enumerateDevices`); default is the system default. In the desktop app on a Mac the app lists them, because the web view tells its page no names until it has recorded once, and a microphone is remembered by its name: of two with the same name, the first is used. A chosen device that's gone falls back to the default with "Using the default microphone; <label> isn't connected." Settings keeps the label beside the device id, and still lists a chosen device that isn't connected.

### §5.4 Crash safety

- `MediaRecorder` delivers a chunk every second. Each chunk is written into the memo folder as it arrives (desktop and NAS; the browser's private folder when browser-only): `.voxlet/recording/<id>.json` holds the start time and type, and the audio goes into `<id>.0000.part`, `<id>.0001.part`… of a minute each, the part being filled written again with each chunk. Joined in order, the parts are the recording. The spool is removed once the memo is saved, and kept while a failed save waits for Try Again. If a write fails, recording goes on and the notice says it isn't kept safe against a crash.
- On start, and once more 11 seconds later, a leftover in-progress recording (one not written to in the last 10 seconds, so not another window's) opens the recovery dialog, "A recording didn't finish", with its start time and length: **Save It** (default; fixes the duration as in §4 and saves it as a memo) or **Discard** (moves its audio to `.voxlet/trash/` as "Unfinished recording <id>"). Escape asks again on the next start.
- A lost microphone (the track ends) stops the recording and saves what was captured, with "Recording stopped: the microphone was disconnected." On desktop, sleep does the same, with "Recording stopped: the computer went to sleep."

### §5.5 System audio (desktop, 1.2)

- Desktop only. Offered on macOS, where the app captures system audio through a Core Audio tap, and on Windows, where the web view captures it while sharing a screen. Linux and the browser and NAS pages don't show the choice.
- **Record from** has three values: **Microphone** (the default, as in 1.0), **System Audio** (what the computer plays) and **Microphone + System Audio** (both mixed into one track, for calls). It's chosen in Settings (§14), from the **Record from…** dropdown beside the record button (desktop only, off while recording), or with the ⌘K commands **Record from Microphone**, **Record from System Audio** and **Record from Microphone + System Audio**. All three change the same setting, and the choice stays until it's changed again. It can't change during a recording.
- How it's captured: on a Mac the app taps everything the computer plays (Core Audio, at the sound card's own rate, in stereo) and hands the samples to the page, which plays them into the stream it records and into nothing else. While nothing plays the recording's clock goes on, so a silence is as long as it was. On Windows the page calls `getDisplayMedia`, stops the video track at once and keeps the audio; WebView2 asks the user which screen to share. The app asks for the system audio's permission first in both.
- Mixing: Web Audio joins the microphone and the system audio into one `MediaStreamAudioDestinationNode` with two channels, the microphone on both, and `MediaRecorder` records that as Opus at 128 kbit/s. Stereo and the higher rate are for music and film sound: summed to mono at the voice rate of 48 kbit/s they sounded squashed and muddy. The level meter and live waveform show the mix. The audio-processing switches (§4) apply to the microphone only; the system audio is asked for with echo cancelling, noise suppression and automatic gain off, so it's never processed.
- Permission: the app's `Info.plist` carries `NSAudioCaptureUsageDescription` ("Voxlet records the sound your Mac plays when you choose System Audio."). If capture is refused, the notice says "Voxlet can't record system audio." with **Open Privacy Settings**, which opens Privacy & Security › Screen & System Audio Recording. The system audio is asked for before the microphone, so a refusal leaves nothing open.
- If the system audio ends during a recording (permission withdrawn, output device gone), the recording stops and saves with "Recording stopped: system audio ended." A lost microphone in the mixed mode stops it as in §5.4.
- Feedback: with **Microphone + System Audio** and speakers rather than headphones, the microphone also hears the speakers. The first such recording shows the notice "Use headphones so the other side isn't recorded twice." once.
- The memo's details record the source as `source`: `mic`, `system` or `both`. Memos without it are `mic`, and a value Voxlet doesn't know is kept as it is. Crash safety (§5.4) is unchanged: the chunks come from the one recorder.
- Headless runs (automated checks) never capture what the computer plays: the app sends a test tone instead, and records the request where a prompt would have been.
- 1.2 status: the three commands are in the File menu of the menu bar and in ⌘K. A dropdown keeps its own plain keys (arrows, letters, Space), but ⌘/Ctrl shortcuts still run while it has focus, so ⌘N records straight after choosing. Checked by hand on a real Mac: recording system audio works. Not yet checked by hand: the permission prompt, what a refusal looks like to the page (an error is assumed; silence would record an empty memo), whether the Privacy pane above is the right one, whether the screen source also needs Screen Recording permission, and whether the ad-hoc signed build keeps the permission after a rebuild.

## §6 List and playback

### §6.1 Window

- Sidebar (hideable, ⌘⇧S): **All Recordings**, **Unfiled**, the folders by name, **Recently Deleted**. Main pane: the search box, then the memo list. Below it, the player for the selected memo.
- Toolbar: record button, the Record from dropdown beside it (desktop, §5.5), sidebar toggle, search. Status bar: notices (§13), the folder name, the sync state on desktop (§12).
- 1.0 status: the sidebar, its toggle and the search box are built. Recently Deleted in the sidebar opens the Recently Deleted window rather than showing the trash in the list. The search box sits at the top of the main pane, not in the toolbar.

### §6.2 Memo list

- Newest first by `created`. Each row: title, date (`Today 14:32`, `Yesterday`, weekday within 7 days, else `19 Nov 2026`), duration (`m:ss` or `h:mm:ss`), a small waveform from `peaks`, and a mark when a transcript exists.
- Empty: "No recordings. Press ⌘N to record." (no welcome card). On a touch device with no mouse, "Tap the record button" instead of "Press ⌘N".
- Arrow keys move the selection; Enter renames; Space plays or pauses.

### §6.3 Player

- Play/pause (Space), the scrubber over the waveform (click or drag to seek), elapsed and remaining time, back 15 s (←), forward 15 s (→), speed (0.5, 0.75, 1, 1.25, 1.5, 2; `[` and `]`), **Skip Silence** toggle (§6.4).
- Playback position isn't saved; selecting a memo starts at 0.
- The transcript, when there is one, shows under the player as plain text.

### §6.4 Skip silence

- While on, stretches quieter than −45 dBFS for longer than 0.7 s are skipped, keeping 0.2 s at each edge. Found by the engine from decoded samples (`silentRanges`), computed once per memo when it is first played with the toggle on. The setting is per device (§14).
- 1.0 status: built, with ⇧⌘K and a Skip Silence button in the player. Not applied inside the trim view, which plays exactly what it shows.

## §7 Trim

- **Trim…** (⌘T) opens the trim view over the player: the waveform with two handles, start and end, playable between them. **Trim** saves, **Cancel** (Escape) leaves.
- The engine trims WebM losslessly: it keeps the Opus blocks whose timestamps fall in the range (Opus frames are 20 ms, each decodable on its own), rebases their timestamps, and rewrites duration and cues. No re-encoding, so the same code runs in the browser, the server and the CLI. Precision is one frame (20 ms).
- The previous audio goes to the trash first (§9) as `<base> (before trim <YYYY-MM-DD-HHmmss>).webm`, then the trimmed audio replaces it, then `durationMs` and `peaks` update. A trimmed memo with a transcript keeps it, with "The transcript is from before the trim." under it until transcribed again.
- Undo (⌘Z) restores the previous audio from the trash.
- A range shorter than 0.5 s can't be saved (the Trim button is disabled).
- 1.0 status: trim, its trash copy and undo are built in the app. The new `peaks` are resampled from the stored ones, not decoded again. A trim marks the transcript `beforeTrim` in the `.json`, which shows the note; Undo of the trim restores the old transcript's mark. The CLI's `trim` does the same.

## §8 Rename and details

### §8.1 Title

- **Rename** (Enter on the selected memo, or double-click the title) edits the title in place. Enter saves, Escape cancels. Empty or only spaces reverts. Leading and trailing spaces are trimmed; 200 characters at most.

### §8.2 Renaming files

- The new base name keeps the date and time and takes the new title (§3.1). Holding the memo's lock (§3.3), Voxlet renames the audio and the `.txt`, then writes the `.json` under its new name with the new `audio` and title, then removes the old `.json`. Scans skip a memo whose lock is held, and adopt nothing until the lock is gone, so a half-done rename never shows as two memos. After a crash mid-rename, the next scan finds a `.json` that names a missing audio file. If exactly one audio file in the same folder has the same date-time prefix and no other `.json` names it, the scan points the `.json` at that file and renames the `.json` and `.txt` to match.
- A rename that fails partway is rolled back; the notice says "Couldn't rename <title>."
- 1.0 status: renames run their steps in order and undo the done ones on failure, and the crash mend runs on the first scan. Memo locks (§3.3) are not built yet, so another app renaming the same memo at the same moment is caught only by the version check (§10).

## §9 Delete and trash

- **Delete** (⌘⌫) moves the memo's files to `.voxlet/trash/` with a `.deleted.json` beside them (original folder, deleted-at). Notice "Deleted <title>." with **Undo**.
- **Recently Deleted** lists trashed memos with **Recover** and **Delete Now** (asks first: "Delete <title> forever? This can't be undone."). Items older than 30 days are removed on start, and the window says so above the list.
- A recovered memo goes back to its folder under its old base name, or `<base> (2)` when that is taken again. Two trashed memos with the same base are kept apart the same way inside the trash.
- Until the sidebar (§11) lands, Recently Deleted is a dialog opened from ⌘K and the menu bar.

## §10 Conflicts

- A write whose version doesn't match the disk opens "<title> changed somewhere else", saying what differs (title, audio, transcript), with **Keep Both** (default: saves this window's version as a new memo with a new id and the title "<title> copy"), **Keep Mine** and **Use Theirs**. Nothing merges or overwrites without the user choosing.

## §11 Folders

- **New Folder** (⌘⇧N) in the sidebar creates a subfolder, named in place ("New Folder", numbered). **Rename Folder** renames the directory. **Delete Folder** moves its memos to the trash (asks first: "Delete <folder> and its N recordings?"), then removes the empty directory.
- **Move to Folder…** (⌘⇧M, the context menu, or dragging a row onto a sidebar folder) moves the memo's files, renaming with ` 2` if the base is taken there. Typing a name no folder has offers **New Folder “<name>”** last in the list; picking it makes the folder and moves the memo into it, and Undo moves the memo back and removes the folder.
- 1.0 status: built, each with Undo (§13). A move writes the new metadata before removing the old, and puts every file back if a step fails. Rename Folder moves the folder's files into a new directory (a case-only rename goes through `.voxlet/renaming`) and refuses a folder with subfolders in it. Delete Folder keeps the folder when files other than memos (or `.DS_Store`, `Thumbs.db`, `desktop.ini`) are left, and says so. A move refused because the memo changed elsewhere (§10) says so and reads the folder again instead of opening the conflict dialog.

## §12 Sync (desktop ↔ NAS)

- Settings → Sync: the NAS server's URL (`http://nas.local:8812`) and an optional token. Off until a URL is set.
- The desktop keeps `.voxlet/sync.json`: per memo `id`, the versions of its files and its relative path as of the last sync (the base).
- A sync pass: fetch the server's manifest (`GET /api/manifest`: per memo id, path and file versions, plus tombstones for deleted ids); compare each id three ways (base, local, remote):
  - changed on one side only: copy that side's files to the other (audio uploaded or downloaded in full, `If-Match` versions on upload);
  - new on one side: copy;
  - deleted on one side and unchanged on the other: move to trash on the other;
  - changed on both sides, or deleted on one and changed on the other: a conflict. The memo gets a sync mark and the dialog of §10, "<title> changed on the NAS and here", with **Keep Both** (default), **Keep Mine**, **Use Theirs**.
- Runs on start, 2 s after each local change, every 60 s, and from **Sync Now** (⌘⇧Y). One pass at a time. In-progress recordings never sync.
- Status bar: "Synced 14:32", "Syncing…", "Sync: NAS not reachable" (retries on the 60 s schedule, no dialog), "Sync: 1 conflict".
- The browser and NAS client need no sync: they work on the server's folder directly.
- 1.0 status: built on desktop. The engine compares each memo's file versions with the base; the server's tombstones aren't read yet, since a memo missing on one side and unchanged on the other is already a deletion. The row's sync mark isn't built: the conflict dialog opens on its own, one conflict at a time, and closing it leaves the rest for the next pass. Keep Both saves this side's copy as "<title> copy" and takes the NAS version. The desktop's NAS calls go through the app rather than the page, so the server needs no CORS headers.

## §13 Notices and undo

- One notice slot in the status bar, as in the sibling apps: the newest message replaces the last, errors stay until dismissed, others fade after 6 s.
- Undo/redo (⌘Z, ⇧⌘Z) covers rename, move, delete, trim, folder create/rename/delete and transcript delete. Settings changes and recordings aren't undo steps (a new recording is undone by deleting it).

## §14 Settings

- Per device: input device, Record from (desktop, §5.5), the three audio-processing switches (§4), skip silence, playback speed, theme (System, Light, Dark), sidebar shown, sync URL and token (desktop), transcription engine paths (§15).
- In the folder (`.voxlet/settings.json`): nothing in 1.0; the file is created only when a folder setting exists.

## §15 Transcription

- Engine: whisper.cpp's `whisper-cli`, run as a child process by the desktop app, the NAS server or the CLI, never by the page. Audio is converted with `ffmpeg -i <audio> -ar 16000 -ac 1 -c:a pcm_s16le <tmp>.wav`, then `whisper-cli -m <model> -f <tmp>.wav -l auto -oj -of <tmp>` and the JSON is read for text and language. Temp files go in the OS temp folder and are deleted afterwards.
- Found by: the `whisper-cli` and `ffmpeg` paths in Settings, else `PATH`, else `/opt/homebrew/bin` and `/usr/local/bin`. Model: Settings path, else `VOXLET_WHISPER_MODEL`, else `~/.cache/voxlet/ggml-large-v3-turbo.bin`. Missing pieces make **Transcribe** show "Transcription needs whisper-cli, ffmpeg and a model. See docs/guides/transcription.md." Voxlet never downloads a model by itself.
- **Transcribe** (⌘⇧T, context menu) queues the selected memo. One job at a time per process; the row shows "Transcribing" with dots that go . .. ... while it works, and "40%" after it once `whisper-cli`'s progress output gives one (it reports once per 30 seconds of audio, so a short memo shows no percentage; never "0%"); **Cancel Transcription** stops it. Settings has **Transcribe new recordings automatically**, off by default.
- Result: `<base>.txt` written, `transcript` added to the `.json` (§3.2). Transcribing again replaces both. **Delete Transcript** removes them (undoable).
- Browser-only mode (no NAS folder): **Transcribe** is disabled, with "Transcription needs the desktop app or the NAS server." Only the desktop app shows the whisper-cli, ffmpeg and model paths in Settings.
- NAS server: transcription is available when the Docker image is built with `--build-arg WHISPER=1` (adds whisper.cpp and ffmpeg) and a model is mounted at `/models`. The browser client sends `POST /api/memos/<id>/transcribe` and polls its status.
- 1.0 status: built in the desktop app and the NAS server (`docs/guides/transcription.md`). The desktop app runs the tools and hands the text back; the page writes `.txt` first, then the `.json`, with version checks. The server writes them itself, one job at a time, and keeps the last 100 jobs; `DELETE /api/jobs/<id>` cancels. The server takes `VOXLET_WHISPER_CLI`, `VOXLET_FFMPEG` and `VOXLET_WHISPER_MODEL`, and the first `ggml-*.bin` in `/models`. In a browser with no NAS server **Transcribe** stays enabled and says why it can't run, so it's found in ⌘K. The Docker image's `WHISPER` build arg isn't built yet. A transcription under way doesn't hold up closing the window; the desktop stops it on quit.

## §16 Search

- The search box (⌘F) filters the current list by title and transcript text, case- and accent-insensitive, all words must match. Escape clears it. Matches in the transcript are highlighted under the player.
- 1.0 status: built, over titles and transcripts, with highlights in the transcript under the player.

## §17 Commands and shortcuts

| Command                              | Shortcut | Group    |
| ------------------------------------ | -------- | -------- |
| New Recording / Stop Recording       | ⌘N       | File     |
| Pause / Resume Recording             | ⌘⇧P      | File     |
| New Folder                           | ⌘⇧N      | File     |
| Open Memo Folder…                    | ⌘O       | File     |
| Sync Now (desktop)                   | ⌘⇧Y      | File     |
| Undo / Redo                          | ⌘Z / ⇧⌘Z | Edit     |
| Rename                               | Enter    | Edit     |
| Trim…                                | ⌘T       | Edit     |
| Move to Folder…                      | ⌘⇧M      | Edit     |
| Delete                               | ⌘⌫       | Edit     |
| Transcribe / Cancel Transcription    | ⌘⇧T      | Edit     |
| Find                                 | ⌘F       | Edit     |
| Play / Pause                         | Space    | Playback |
| Back 15 Seconds / Forward 15 Seconds | ← / →    | Playback |
| Slower / Faster                      | [ / ]    | Playback |
| Skip Silence                         | ⌘⇧K      | Playback |
| Show Sidebar                         | ⌘⇧S      | View     |
| Command Menu                         | ⌘K       | Help     |
| Keyboard Shortcuts                   | ⌘/       | Help     |

- All of these come from one command catalog that feeds the keyboard, ⌘K, context menus, the native menu bar and the Keyboard Shortcuts window.
- **Press a Shortcut…** in the Keyboard Shortcuts window looks up each key pressed in the catalog instead of running it, and names its command (every command that shares the key, disabled ones too), the wait for a two-key shortcut's second key, or no command. It can never trap the keyboard: Escape is never taken (it ends the mode, and a second Escape closes the window), the **Stop** button ends it, closing the window ends it, 30 seconds without a key ends it (the window says so), and if the lookup throws, the mode ends and the next key reaches the app. Memo rows have a context menu: Play, Rename, Trim…, Move to Folder…, Transcribe, Show in Finder (desktop), Delete.
- 1.0 status: the row menu is built with Play / Pause, Rename, Trim…, Move to Folder…, Transcribe and Delete; right-clicking a row selects it first, and ⇧F10 or the menu key opens it under the selected row. Trim… is off, with "Trim works on WebM memos", for other formats. Show in Finder isn't built.

## §18 Where the folder lives

- Desktop: **Open Memo Folder…** (⌘O); the last one reopens (`folder.json` in the app's data folder). First start asks **Use iCloud Drive/Voxlet** (created when chosen) or **Choose Folder…**. On a Mac with iCloud Drive turned on the offer is the root of iCloud Drive (`~/Library/Mobile Documents/com~apple~CloudDocs/Voxlet`, iCloud Drive/Voxlet in Finder); on Windows, Linux or a Mac without iCloud Drive it is **Use Documents/Voxlet**. Checks that move the Documents folder (`VOXLET_DOCUMENTS`, or a headless run's throwaway profile) always get Documents/Voxlet inside it, never iCloud Drive. A folder chosen before stays where it is; nothing is moved. A remembered folder that's gone is named in the same question; nothing is created in its place.
- Browser: memos live in the browser's private folder (the origin-private file system, same layout as on disk), with "Stored in this browser" in the status bar. Voxlet asks the browser to keep that storage (`navigator.storage.persist()`). A browser with no site storage keeps memos in memory for that window only and says so. **Export…** downloads a memo's audio.
- Browser folder: **Open Memo Folder…** (⌘O) picks a folder on disk by what the browser can do. With `showDirectoryPicker` (Chrome, Edge) the folder is read and written like the desktop's. Without it, `<input type="file" webkitdirectory>` (Firefox, Safari) hands over a snapshot that Voxlet opens read-only: listing, playing, skipping, speed, Skip Silence and search work; every command that writes (record, rename, trim, move, delete, folders, transcribe, undo, redo, Recently Deleted) is off and gives the reason, and there is no trash purge, recovery or rename mending. With neither, a notice names the desktop app and the NAS server. A picked folder is forgotten when the page closes; every visit starts in the browser's own storage, and **Use Memos in This Browser** goes back to it.
- NAS: the folder the server is started with (§19).

## §19 NAS server

- `node:http`, no framework. Serves the static client and `/api` over one folder (`--dir`, or `VOXLET_DIR`). Port 8812 (`--port`, `PORT`).
- `GET /api/info`, `GET /api/manifest`, `GET /api/memos` (metadata list), `GET /api/files/<path>` (supports `Range` requests so audio seeks), `PUT /api/files/<path>` with `If-Match`, `POST /api/memos/<id>/rename|move|trash|recover`, `POST /api/memos/<id>/transcribe`, `GET /api/jobs/<id>`.
- Every path is confined to the root (symlinks included). `Host` is checked against localhost, IP addresses and `VOXLET_HOSTS`. When `VOXLET_TOKEN` is set, every `/api` request needs `Authorization: Bearer <token>`.
- Uploads are capped at 1 GB per file. Docker image as the siblings (`Dockerfile`, `compose.example.yaml`), with the `WHISPER` build arg of §15.
- 1.0 status: built, with the Docker image and `docs/guides/nas.md`. The page reaches the folder through file endpoints besides the ones above: `GET /api/list?dir=`, `DELETE /api/files/<path>`, `PUT` and `DELETE /api/dirs/<path>`, and `POST /api/move`, with `If-None-Match: *` on `PUT` to create. The page knows it is on the server from a `<meta name="voxlet-server">` the server adds to the page, and keeps the token in the browser's local storage. `POST /api/memos/<id>/transcribe` answers 501 when the server found no whisper tools. The `WHISPER` build arg isn't built yet (§15).

## §20 CLI

`voxlet` on the same engine and the Node file store, over `--dir` (or `VOXLET_DIR`):

- `voxlet list [--folder <f>] [--json]`: id, date, duration, title, transcript mark.
- `voxlet show <id|title>`: metadata and transcript.
- `voxlet rename <id> <title>`, `voxlet move <id> <folder>`, `voxlet delete <id>` (to trash), `voxlet recover <id>`.
- `voxlet trim <id> --start <s> --end <s>`: the same lossless trim as §7.
- `voxlet transcribe <id|--all-untranscribed>`: §15.
- `voxlet import <file…> [--folder <f>]`: copies audio in and writes metadata (§3.4).
- `voxlet search <words>`.
- Exit codes: 0 ok, 1 error, 2 bad usage, 3 conflict. `apps/cli/skill/SKILL.md` teaches an agent to use it.
- 1.0 status: built (`docs/guides/cli.md`). A memo is named by its id, or by its title when exactly one memo has it. `recover` also takes the name it has in Recently Deleted. `import` takes the date and time from a `YYYY-MM-DD HHmm Title` name, else the file's modified time, and reads the length of WebM, WAV and MP4/M4A files (0 for Ogg and MP3, as for memos with no recorded length). `transcribe` finds the tools as the server does (`PATH`, `VOXLET_WHISPER_CLI`, `VOXLET_FFMPEG`, `VOXLET_WHISPER_MODEL`). `--json` works on `list`, `show` and `search`. Like the app, the CLI takes no `.lock` yet: the version checks catch a change made meanwhile and exit 3.

## §21 Look

- The list is the content; neutral chrome, one accent (red for recording, the app accent for selection and the playhead). System font. Dark mode follows the system unless set. Reduced motion stops the live waveform's animation (it shows the level as a static bar).
- 1.0 status: built. The recording row at the top of the list shows the last four seconds as a live waveform in the record red.
- Keyboard focus is drawn by the app, never the browser's default ring: one 2px ring in the focus colour (the accent), in light and dark. Plain buttons and fields show it when reached by keyboard. In lists, menus and choice groups (the memo list, the sidebar's places, menus, the theme) the current item comes from app state (the selection, the current place, the menu's highlight, the chosen theme); it is the group's one Tab stop, wears the focus style while the keyboard is in use (not after a click, like every other control), and DOM focus follows it (roving tabindex). A dialog box that holds focus itself, after a click on its empty space, wears the ring. After a dialog or menu closes, focus goes to the current item of the group its opener was in, so it lands on the selected row even if the selection changed or the opener was deleted.
