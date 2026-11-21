# Voxlet 1.1: system audio

Records what the computer plays, alone or mixed with the microphone, in the desktop app (PRD §5.5). Each slice leaves `just check` green and the app working.

- [ ] **1. Spike: loopback in the packaged app.** A throwaway branch where the desktop app records system audio through `setDisplayMediaRequestHandler` with `audio: 'loopback'` on Electron 45. The owner runs it by hand, because the first capture shows a macOS permission prompt. Settle: what a refusal looks like to the page (an error or silence), which Privacy & Security pane to open, whether the ad-hoc signed build keeps the permission after `just install-desktop` rebuilds it, and whether the screen source needs Screen Recording permission too. Write the answers into PRD §5.5, then delete the branch.
- [ ] **2. Recorder sources** (§5.5, §4). `RecorderHost` gains `getSystemAudio()`. The recorder takes a source (`mic`, `system`, `both`), builds the Web Audio mix, applies processing to the microphone only, and stops and saves when the system track ends. `source` in the memo details (`packages/core`). Unit tests with generated streams. Waits on 1.
- [ ] **3. Desktop capture** (§5.5). Main process: the one-shot display-media gate over IPC, own origin only, everything else denied; `NSAudioCaptureUsageDescription` in `electron-builder.yml` with a packaging test; the refusal notice with Open Privacy Settings; capability check (macOS 14.2+, Windows). Headless mode answers with a generated tone instead of real capture, so checks show no prompt. Desktop scenario: record from each source and check the saved memo's length and `source`. Waits on 2.
- [ ] **4. Choosing the source** (§5.5, §14, §17). Settings "Record from" choice, the menu on the record button, the three ⌘K commands (disabled while recording), the headphones notice, `docs/controls.md` and `docs/features.md`. Web build hides all of it. Browser and desktop scenarios. Waits on 3.
- [ ] **5. Docs and release.** A system-audio part in the desktop guide (permission, headphones), CHANGELOG, version 1.1.0. Waits on 4.

The owner checks real capture by hand after slice 3 and slice 4: a video playing, then a call with headphones.
