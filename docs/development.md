# Development

Voxlet is a TypeScript pnpm workspace: a pure engine, a Preact and signals interface built once by Vite, and a desktop app, a Node server and a CLI around it. The desktop app is a small Rust program around the system's own web view ([Tauri](https://tauri.app)). The rules in `AGENTS.md` at the repository root apply to everyone working on it, and the packages and their layer rules are in [architecture.md](architecture.md).

## Getting set up

You need Node 22.18 or later and [just](https://github.com/casey/just). The desktop app also needs [Rust](https://rustup.rs) 1.94 or later and [what Tauri needs on your system](https://tauri.app/start/prerequisites/).

```bash
just setup                  # install dependencies (pnpm via corepack)
just web                    # web client dev server on http://localhost:5173, memos in the browser's own storage
just desktop                # desktop app in dev mode (builds the web client first)
just run-desktop-headless   # desktop app with no window or Dock icon, on throwaway data, answering requests on stdin (below)
just run-server <dir>       # the NAS server over a folder on http://localhost:8812
just preview-web            # the built web client as it is served, on http://localhost:4173
just voxlet <args>          # the CLI over a memo folder: just voxlet list --dir ~/Memos
just build                  # the web client, the NAS server and the CLI (build-desktop: the desktop app)
just clean                  # remove build output (clean-all also removes node_modules)
```

`just --list` shows every recipe with its description.

## Checking your work

Run these after every change:

```bash
just check         # format, lint, typecheck, tests, build, the desktop app's Rust code: everything CI checks
just e2e           # browser scenarios in Chromium and WebKit, with a fake microphone playing a generated tone
just e2e-desktop   # the built desktop app, headless, with throwaway profiles and folders
```

`just test <file>` or `just test -t "name"` runs some tests, and `just check-arch` runs only the architecture rules. Nothing a check runs may appear on screen or use the real microphone.

Playwright can't attach to the desktop app, so a debug build answers requests on its stdin when it runs headless: each line is one, such as `{"id":1,"op":"eval","arg":"document.title"}`, and each line of its output is an answer (`apps/desktop/src-tauri/src/checks.rs`). `e2e/desktopApp.ts` sends them, and `e2e/desktopPage.ts` finds the page's memos, buttons and fields and listens to what was recorded. Outside Chromium every check runs `e2e/quiet.js` in the page first: memos play muted, and the microphone is a tone whose pitch climbs, so a recording tells when each moment of it was made.

## Looking at the app

`just drive` opens the built client in a headless browser with a fake microphone, runs steps and saves screenshots to `.e2e-results/drive/`:

```bash
just drive key:ControlOrMeta+KeyN wait:0:02 shot:recording
just drive --dark cmd:"Keyboard Shortcuts" shot:shortcuts aria
```

Steps are `cmd:<command>`, `key:<chord>` (key codes, not letters), `type:<text>`, `click:<text>`, `wait:<text>` (up to 5 seconds), `shot:<name>`, `aria` and `eval:<expression>`.

### Adding a command

1. Add it to the catalog in `apps/web/src/app/commands.ts` with its group and shortcut.
2. Add its row to `docs/controls.md`; a test compares the two.
3. Add a scenario in `e2e/` and, for a new feature, a section in `docs/features.md`.
4. Run `just check` and `just e2e`.

## Transcription

```bash
just install-transcription   # whisper-cli and ffmpeg from Homebrew (macOS)
just download-model          # large-v3-turbo, about 1.6 GB, into ~/.cache/voxlet
just download-model small    # base.en, about 150 MB, English only
```

## Building and releasing

```bash
just package-desktop       # .dmg and .zip on macOS in apps/desktop/release
just package-desktop-dir   # the .app only (macOS), for local testing
just install-desktop       # package and install into /Applications (macOS)
just docker-build          # the NAS image; --build-arg WHISPER=1 adds local transcription
just icons                 # render the app icons and favicon from assets/icon.svg (needs Inkscape)
```

The package is signed ad hoc, so it runs on Apple silicon. For a Developer ID, set `signingIdentity` and `hardenedRuntime` in `apps/desktop/src-tauri/tauri.conf.json`; the microphone entitlement is already in `apps/desktop/build/entitlements.mac.plist`. A release build has no developer tools and doesn't answer requests on stdin.

A release adds its section to `CHANGELOG.md`, sets the version, and pushes a `vX.Y.Z` tag. `.github/workflows/release.yml` then builds the desktop app for every system and publishes it with that CHANGELOG section. `check.yml` runs `pnpm check` on pull requests, and `docker.yml` builds the NAS image by hand.
