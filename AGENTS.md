# Voxlet: notes for agents

Voxlet records, lists and plays voice memos. Each memo is a plain audio file (Opus in WebM; older memos and imports can be `.m4a`, `.ogg`, `.mp3` or `.wav`) with a small `.json` file beside it, named `YYYY-MM-DD HHmm Title`. One static web build runs in the browser and inside the desktop app (Tauri, in Rust). A NAS server, sync, trimming, transcription with whisper.cpp and a `voxlet` CLI run on the same engine.

Read these before you change anything:

- [docs/plans/prd.md](docs/plans/prd.md): the spec. Code cites it as `PRD §n`. When behaviour changes, change the section too. If something isn't in the PRD, ask, then write the answer in.
- [docs/plans/1-voxlet-1.0.md](docs/plans/1-voxlet-1.0.md): the slices to 1.0, ticked as they land.
- [docs/controls.md](docs/controls.md) and [docs/features.md](docs/features.md): tests check both against the code.

## Layout

| Package | What it holds | May import |
| --- | --- | --- |
| `packages/core` | The engine: memo model, file names, metadata, WebM duration and cues, peaks. Pure: no DOM, no Node, no Preact, not even `TextEncoder`. | nothing else here |
| `packages/node-files` | Atomic writes and the folder store on Node. | core |
| `packages/ui` | The store interface and its browser adapters, the recorder, the player, settings, the command catalog, shared components. | core |
| `apps/web` | The window: controller, commands, components, `main.tsx`. | core, ui |
| `apps/desktop` | The desktop shell in Rust (Tauri): the bridge script, the folder, the menu bar, microphone permission, system audio, packaging. Nothing in TypeScript. | nothing |
| `apps/server` | The NAS server: the web client and a file API over one folder, transcription jobs. | core, node-files, ui |
| `apps/cli` | The `voxlet` command over a folder, and `skill/SKILL.md`, its guide for agents. | core, node-files, ui |

`test/architecture.test.ts` enforces the layers and these rules, with a message that says what to do instead:

- Timers and animation frames only in `packages/ui/src/schedule.ts`.
- `useEffect` only in `Dialog`, `ListPopup` and `focusTrap`.
- Browser storage only in `settings.ts` and `platform/`.
- Key listeners only in `packages/ui/src/commands/`.
- No `fetch`.
- Tests import a package through its `src/index.ts`.

## Rules

- **One command catalog** (`apps/web/src/app/commands.ts`). The keyboard, ⌘K, the menu bar, toolbar buttons, the Keyboard Shortcuts window and `docs/controls.md` all come from it. Never wire a key or a menu item past it.
- **Files only through the store interface.** The window never knows whether memos are in memory, in the browser's private folder (OPFS) or on disk.
- **Never lose a recording.** Saves are create-only: a name that is taken is never overwritten, and the audio is written before its metadata. Nothing is deleted without going to the trash.
- **Plain keys from the list.** The memo list is one `role="listbox"` with `aria-activedescendant`; rows never take focus, so Space and the arrows keep working.
- **Dependencies.** Preact and `@preact/signals` at run time. Ask before adding any package, and pin exact versions.
- **Exceptions need the owner's OK.** Never add to `test/architecture-baseline.json`. An `eslint-disable`, a `@ts-expect-error` or an ignored error goes in `test/architecture-exceptions.json` only after the owner agrees.
- **The microphone.** Never record from the real microphone without asking. Tests and the driver use a fake microphone that plays a generated tone.
- **Check UI headlessly.** Nothing may appear on the owner's screen: no window, dialog, popup menu, permission prompt, sound or other app. Use `just drive`, `just e2e` or `just e2e-desktop` (headless Chromium and Playwright), never `open` or a visible browser. The desktop app takes `--headless` (or `VOXLET_HEADLESS=1`): no window or Dock icon, muted, a throwaway profile, and every native prompt recorded instead of shown (`HeadlessLog` in `apps/desktop/src-tauri/src/main.rs`). A new native dialog, menu or link goes through it too. Its page gets a tone for a microphone (`e2e/quiet.js`), and the app, the web view and the page each refuse a real one. A panic in a headless run is written to stderr and exits with 1, so macOS never shows a crash report. Stop every process a test starts, as the `desktop` fixture in `e2e/desktopPage.ts` does. Use fixture data only.
- A behaviour change comes with a test. A bug fix leaves a test that would have caught it.
- Markdown: one line per paragraph, no hard wraps.
- Use the terms in [GLOSSARY.md](GLOSSARY.md) in code, docs and commit messages, and add a term there when a new concept appears.

## Commands

```bash
just setup
just check
just e2e
just e2e-desktop
just drive key:ControlOrMeta+KeyN wait:0:02 shot:recording
```

`just check` (format, lint, typecheck, tests, build) passes before every commit. `just --list` shows the rest. The app icon's source is `assets/icon.svg`; `just icons` renders the desktop icons and the favicon from it, and the rendered files are committed.

CI: `.github/workflows/check.yml` runs `pnpm check` on pull requests and by hand, `release.yml` builds the desktop app for every system on a `vX.Y.Z` tag and publishes it with that version's CHANGELOG section, and `docker.yml` (by hand) builds the NAS image and checks that it starts.

## Git

Commit on `main` in small steps. Merge without merge commits: rebase, then `git merge --ff-only`. The repo is local only for now.
