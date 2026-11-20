# Voxlet 1.0 slices

Each slice leaves `just check` green and the app working.

- [x] **1. Skeleton + record, list, play** (§3.1, §3.2, §3.3, §4, §5.1, §5.2, §6.1 to §6.3, §17 partial, §18). Workspace, `packages/core` (memo model, base names, metadata read/write, WebM duration and cues fix), `packages/ui` (store interface, `MemoryStore`, `BrowserStore` on the browser’s private folder (OPFS), contract test, catalog, ⌘K, ⌘/), `packages/node-files` (folder store), `apps/web`, `apps/desktop` (folder store over the bridge, microphone permission, headless mode). Tests on generated WebM. Playwright with a fake microphone fed from a generated WAV.
- [x] **2. Crash-safe recording** (§5.3, §5.4): chunk spooling, recovery dialog, input device, mic loss. Waits on 1.
- [x] **3. Rename, delete, trash, undo, conflicts** (§8, §9, §10, §13). Waits on 1.
- [x] **4. Trim** (§7): lossless WebM block trim in core, trim view. Waits on 3.
- [x] **5. Folders and search** (§6.1, §11, §16). Waits on 3.
- [x] **6. Waveforms, speed, skip silence** (§6.3, §6.4, §21). Waits on 1.
- [x] **7. NAS server + Docker** (§19, §3.4 scanning on the server). Waits on 3.
- [x] **8. Sync** (§12). Waits on 7.
- [x] **9. Transcription** (§15) on desktop, server and the CLI. Waits on 7.
- [x] **10. CLI** (§20). Waits on 4, 9.
- [x] **11. Icon, docs, CI, release workflow.** Icon from `assets/icon.svg` (`just icons`); check, release and docker workflows in `.github/workflows`, not run yet (the repo has no remote).
