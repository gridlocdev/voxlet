# Architecture

One static web build is the whole interface. The browser, the NAS server and the desktop app all serve it, and each gives it a different store for the memo files. The CLI uses the same engine and folder store without the interface.

## Packages

| Package | What it holds | May import |
| --- | --- | --- |
| `packages/core` | The engine: the memo model, base names, metadata, WebM duration and cues, peaks. Pure: no DOM, no Node, no Preact. | nothing else here |
| `packages/node-files` | Atomic writes, locks and the folder store on Node, and finding whisper.cpp, for the server and the CLI. The desktop app has the same rules in Rust. | core |
| `packages/ui` | The store interface and its browser adapters, the recorder, the player, settings, the command catalog, shared components. | core |
| `apps/web` | The window: controller, commands, components, `main.tsx`. | core, ui |
| `apps/desktop` | The desktop app in Rust ([Tauri](https://tauri.app)), around the system's own web view: the bridge script, the folder store, the menu bar, the window, microphone permission, system audio, whisper.cpp, headless mode, packaging. | nothing |
| `apps/server` | The NAS server: the web client and a file API over one folder, transcription jobs. | core, node-files, ui |
| `apps/cli` | The `voxlet` command over a folder. | core, node-files, ui |

`test/architecture.test.ts` enforces these imports and the rules listed in `AGENTS.md`, each with a message that says what to do instead.

## Where memos are stored

The window reaches files only through the store interface in `packages/ui/src/platform/`. Its adapters are:

- In memory, for tests.
- The browser's private folder (OPFS), for the web version on its own.
- The NAS server's file API, for the page the server serves.
- The desktop bridge (`voxletNative`, made by `apps/desktop/src-tauri/src/bridge.js`), which calls the folder store in the app (`folder_store.rs`). It keeps the same versions, lock files and atomic writes as `packages/node-files`, so the two can share a folder: change a rule in both.

Every read returns a version (a SHA-256 of the bytes) for each file, and every write sends the version it last read. A different version on disk is a conflict, which the window shows and the user settles. Writes go to a temp file and are renamed into place; a new file is hard-linked, so nothing another program made is replaced. A memo's files are written audio first, then the transcript, then the `.json`, so a crash leaves a memo that still lists. The full rules are in [the spec](plans/prd.md), §3.

## Recording

The recorder (`packages/ui/src/audio/recorder.ts`) runs `MediaRecorder` and hands over a chunk every second. `apps/web/src/app/recordings.ts` starts and stops it for the window, saves each recording, and keeps one whose save failed for **Try Again**. The window writes each chunk into `.voxlet/recording/` in the memo folder at once, so a crash loses at most a second. On stop the engine fixes the WebM's duration and cues, computes the peaks, and the store saves the memo. A leftover recording opens the recovery dialog on the next start, or eleven seconds later when it was written to so recently that another window might still be recording it. In the desktop app the page's process can end on its own; the app then loads the page again, which finds the recording the same way. Closing the window, quitting, logging out and shutting down all wait for the page to save (`closing.rs`).

## Commands

One catalog in `apps/web/src/app/commands.ts` feeds the keyboard, the command menu (**⌘K**), the row menus, the desktop menu bar, toolbar buttons and the Keyboard Shortcuts window. `docs/controls.md` is checked against it.

## Sync and transcription

The desktop app syncs its folder with a NAS server by memo id, asking when a memo changed on both sides. Transcription runs whisper-cli from the desktop app, on the server, or from the CLI, and writes the text beside the memo.
