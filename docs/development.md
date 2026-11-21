# Development

Voxlet is a TypeScript pnpm workspace: a pure engine, a Preact and signals interface built once by Vite, and an Electron app, a Node server and a CLI around it. The rules in `AGENTS.md` at the repository root apply to everyone working on it, and the packages and their layer rules are in [architecture.md](architecture.md).

## Getting set up

You need Node 22.18 or later and [just](https://github.com/casey/just).

```bash
just setup                  # install dependencies (pnpm via corepack)
just web                    # web client dev server on http://localhost:5173, memos in the browser's own storage
just desktop                # desktop app in dev mode (builds the web client first)
just run-desktop-headless   # desktop app with no window or Dock icon, on throwaway data, DevTools on port 9335
just run-server <dir>       # the NAS server over a folder on http://localhost:8812
just preview-web            # the built web client as it is served, on http://localhost:4173
just voxlet <args>          # the CLI over a memo folder: just voxlet list --dir ~/Memos
just build                  # the web client and the desktop app
just clean                  # remove build output (clean-all also removes node_modules)
```

`just --list` shows every recipe with its description.

## Checking your work

Run these after every change:

```bash
just check         # format, lint, typecheck, tests, build: everything CI checks
just e2e           # browser scenarios against the built client, with a fake microphone playing a generated tone
just e2e-desktop   # the built Electron app, headless, with a throwaway profile
```

`just test <file>` or `just test -t "name"` runs some tests, and `just check-arch` runs only the architecture rules. Nothing a check runs may appear on screen or use the real microphone.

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
just package-desktop-dir   # an unpacked app only, for local testing
just install-desktop       # package and install into /Applications (macOS)
just docker-build          # the NAS image; --build-arg WHISPER=1 adds local transcription
just icons                 # render the app icons and favicon from assets/icon.svg (needs Inkscape)
```

A release adds its section to `CHANGELOG.md`, sets the version, and pushes a `vX.Y.Z` tag. `.github/workflows/release.yml` then builds the desktop app for every system and publishes it with that CHANGELOG section. `check.yml` runs `pnpm check` on pull requests, and `docker.yml` builds the NAS image by hand.
