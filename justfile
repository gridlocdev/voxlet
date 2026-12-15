# Voxlet — run `just` to list recipes.
set shell := ["bash", "-cu"]

app_name := "Voxlet"
release := "apps/desktop/release"

default:
    @just --list --unsorted

# ── Run (dev) ─────────────────────────────────────────────────────────────

# Web client dev server (http://localhost:5173). Memos stay in that browser's own storage.
[group('run')]
run-web:
    pnpm --filter @voxlet/web dev

# The NAS server over a folder, serving the built client (http://localhost:8812). Set VOXLET_TOKEN to reach it from other machines.
[group('run')]
run-server dir: build-web build-server
    VOXLET_HOST="${VOXLET_HOST:-127.0.0.1}" node apps/server/out/main.js --dir "{{ dir }}"

# The CLI over a memo folder (`just voxlet list --dir ~/Memos`). See docs/guides/cli.md.
[group('run')]
voxlet *args: build-cli
    node apps/cli/bin/voxlet.mjs {{ args }}

# The Docker image for a NAS (`--build-arg WHISPER=1` adds local transcription).
[group('build')]
docker-build *args:
    docker build -t voxlet {{ args }} .

# Desktop app in dev mode (builds the web client first).
[group('run')]
run-desktop: build-web
    pnpm --filter @voxlet/desktop start

# It answers requests on stdin (docs/development.md).
# Desktop app with no window, Dock icon, sound or microphone, on throwaway data in ./.headless-data.
[group('run')]
run-desktop-headless dir=(justfile_directory() / ".headless-data"): build-desktop
    mkdir -p "{{ dir }}"
    VOXLET_HEADLESS=1 VOXLET_USER_DATA="{{ dir }}" apps/desktop/src-tauri/target/debug/voxlet

# The built web client, as it is served (http://localhost:4173).
[group('run')]
preview-web: build-web
    pnpm --filter @voxlet/web preview

# ── Build and package ─────────────────────────────────────────────────────

# Build the web client, the NAS server and the CLI (`just build-desktop` builds the desktop app).
[group('build')]
build:
    pnpm build

# Build the web client into apps/web/dist.
[group('build')]
build-web:
    pnpm --filter @voxlet/web build

# Build the NAS server into apps/server/out.
[group('build')]
build-server:
    pnpm --filter @voxlet/server build

# The app icons (icns, ico, png) in apps/desktop/build from assets/icon.svg. Needs Inkscape; icns needs macOS.
[group('build')]
icons:
    ./scripts/make-icons.sh assets/icon.svg apps/desktop/build
    sed -e 's/viewBox="0 0 1024 1024"/viewBox="100 100 824 824"/' -e 's/width="1024" height="1024" //' -e '/^<?xml/d' -e '/^<!--/,/-->$/d' assets/icon.svg > apps/web/public/favicon.svg

# Build the CLI into apps/cli/out.
[group('build')]
build-cli:
    pnpm --filter @voxlet/cli build

# Build the desktop app for testing, with the web client inside (a debug build, not packaged).
[group('build')]
build-desktop: build-web
    pnpm --filter @voxlet/desktop build:debug

# Package the desktop app for this OS into apps/desktop/release (.dmg and .zip on macOS).
[group('build')]
package-desktop: build-web
    pnpm --filter @voxlet/desktop package

# Package the .app only (macOS, faster; for local testing).
[group('build')]
package-desktop-dir: build-web
    pnpm --filter @voxlet/desktop package --dir

# Package and install into /Applications (macOS). The old copy goes to the Trash; a running copy is quit and reopened, after you agree.
[group('build')]
[macos]
install-desktop: package-desktop-dir
    #!/usr/bin/env bash
    set -euo pipefail
    target="/Applications/{{ app_name }}.app"
    built=$(ls -d "{{ release }}"/mac*/"{{ app_name }}.app" | head -1)
    # Anchored, so a shell command that merely mentions the path does not count.
    running() { pgrep -f "^$target/Contents/MacOS/" >/dev/null; }
    restart=""
    if running; then
      # Ask in a native dialog; Cancel (or Escape) makes osascript fail, and the install stops.
      if ! osascript >/dev/null 2>&1 <<'APPLESCRIPT'
    display dialog "{{ app_name }} is running. Quit it, install the new version and open it again? A recording in progress is saved first." with title "Install {{ app_name }}" buttons {"Cancel", "Install and Restart"} default button "Install and Restart" cancel button "Cancel" with icon caution
    APPLESCRIPT
      then
        echo "Not installed: {{ app_name }} is still running." >&2
        exit 1
      fi
      # A normal quit, so every window saves its recording before it closes (the same as ⌘Q).
      osascript -e "tell application \"$target\" to quit" >/dev/null
      for _ in $(seq 60); do running || break; sleep 0.5; done
      if running; then
        echo "{{ app_name }} didn't quit (a window may be asking something). Quit it, then run this again." >&2
        exit 1
      fi
      echo "Quit {{ app_name }}."
      restart=1
    fi
    trashed=""
    if [ -d "$target" ]; then
      trashed="$HOME/.Trash/{{ app_name }} $(date '+%Y-%m-%d %H.%M.%S').app"
      mv "$target" "$trashed"
      echo "Moved the old app to the Trash."
    fi
    ditto "$built" "$target"
    lsregister=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
    # Only the installed copy should be registered with Launch Services.
    "$lsregister" -u "$PWD/$built" 2>/dev/null || true
    if [ -n "$trashed" ]; then "$lsregister" -u "$trashed" 2>/dev/null || true; fi
    "$lsregister" -f "$target"
    echo "Installed $target"
    if [ -n "$restart" ]; then
      open "$target"
      echo "Reopened {{ app_name }}."
    fi

# ── Transcription ─────────────────────────────────────────────────────────

# whisper.cpp (whisper-cli) and ffmpeg, from Homebrew. See docs/guides/transcription.md.
[group('transcription')]
[macos]
install-transcription:
    brew install whisper-cpp ffmpeg

# A whisper model into ~/.cache/voxlet: `large` (large-v3-turbo, about 1.6 GB, found with no setting) or `small` (base.en, about 150 MB, English only).
[group('transcription')]
download-model which="large":
    #!/usr/bin/env bash
    set -euo pipefail
    case "{{ which }}" in
      large) file=ggml-large-v3-turbo.bin ;;
      small) file=ggml-base.en.bin ;;
      *) echo "Pick a model: large or small." >&2; exit 1 ;;
    esac
    dir="$HOME/.cache/voxlet"
    target="$dir/$file"
    if [ -f "$target" ]; then
      echo "Already there: $target"
    else
      mkdir -p "$dir"
      # Into a .part file first (resumed if a download was cut short), so a half-downloaded model is never used.
      curl --fail --location --continue-at - --output "$target.part" \
        "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/$file"
      mv "$target.part" "$target"
      echo "Downloaded $target"
    fi
    if [ "$file" != ggml-large-v3-turbo.bin ]; then
      echo "Voxlet looks for ggml-large-v3-turbo.bin by default: set this model's path in Settings, or VOXLET_WHISPER_MODEL=$target."
    fi

# ── Quality ───────────────────────────────────────────────────────────────

# Everything CI checks: format, lint, typecheck, tests, build, and the desktop app's Rust code.
[group('quality')]
check:
    pnpm check

# Run the tests once (pass a file or -t "name" to narrow them).
[group('quality')]
test *args:
    pnpm vitest run {{ args }}

# Run the tests in watch mode.
[group('quality')]
test-watch *args:
    pnpm vitest {{ args }}

# Lint with ESLint.
[group('quality')]
lint:
    pnpm lint

# Typecheck every package.
[group('quality')]
typecheck:
    pnpm typecheck

# Format every file.
[group('quality')]
fmt:
    pnpm format
    cd apps/desktop/src-tauri && cargo fmt

# Check formatting without changing anything.
[group('quality')]
fmt-check:
    pnpm format:check

# Architecture rules only: layers, entry points, platform APIs, swallowed errors, file size. Part of `check`.
[group('quality')]
check-arch:
    pnpm vitest run test/architecture.test.ts

# Record today's architecture violations and exceptions (once, when adopting the rules; refuses after that).
[group('quality')]
arch-baseline:
    ARCH_BASELINE=write pnpm vitest run test/architecture.test.ts

# `just --list` shows only the last line of a recipe's comment, so the summary goes last.
# `--project=web` with the `=`: `--project` takes several names, so `just e2e editing` would read "editing" as one.
# `"$@"` keeps quoting, so `just e2e -g "two words"` stays one pattern.
# Browser scenarios in Chromium and WebKit against the built client, with a fake microphone playing a generated tone.
[group('quality')]
[positional-arguments]
e2e *args: build-web build-server
    pnpm exec playwright test -c e2e/playwright.config.ts --project=web --project=webkit "$@"

# Accept the current screenshots as the new baseline (macOS; look at the diff in .e2e-results first).
[group('quality')]
[positional-arguments]
e2e-update *args: build-web
    pnpm exec playwright test -c e2e/playwright.config.ts --project=web --update-snapshots=changed "$@"

# Drive the app headlessly for a quick look: just drive key:ControlOrMeta+KeyN shot:recording aria
[group('quality')]
[positional-arguments]
drive *steps: build-web
    node e2e/drive.ts "$@"

# Desktop checks: the built desktop app, headless, on throwaway profiles. Arguments filter the tests, as for `just e2e`.
[group('quality')]
[positional-arguments]
e2e-desktop *args: build-desktop build-server
    pnpm exec playwright test -c e2e/playwright.config.ts --project=desktop "$@"

# ── Housekeeping ──────────────────────────────────────────────────────────

# Install dependencies (pnpm via corepack).
[group('housekeeping')]
setup:
    corepack enable
    pnpm install

# Remove build output.
[group('housekeeping')]
clean:
    rm -rf apps/web/dist apps/server/out apps/cli/out apps/desktop/src-tauri/target "{{ release }}" .headless-data .e2e-results .e2e-report .types-e2e .types-test
    find . -name '*.tsbuildinfo' -not -path '*/node_modules/*' -delete

# Remove build output and every node_modules (run `just setup` after).
[group('housekeeping')]
clean-all: clean
    find . -name node_modules -type d -prune -exec rm -rf {} +

# Earlier names, kept so nothing that uses them breaks.
alias web := run-web
alias desktop := run-desktop
alias package := package-desktop
