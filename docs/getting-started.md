# Getting started

You can run Voxlet in a browser, as a desktop app, or as a server on a NAS that any browser on your network opens.

## What you need

- macOS, Windows or Linux for the desktop app; a current browser for the web version (Safari records MP4 instead of WebM).
- To run from source: Node 22.18 or later and [just](https://github.com/casey/just). `just setup` installs pnpm through corepack and every dependency.
- For transcription: whisper.cpp, ffmpeg and a model. See [Transcription](guides/transcription.md).

## Download

Get the desktop app from [Releases](https://github.com/gridlocdev/voxlet/releases):

- **macOS:** the `.dmg` ending `mac-arm64` for Apple silicon or `mac-x64` for Intel. Drag Voxlet to Applications. The build isn't notarized by Apple, so the first time macOS won't open it: choose **Open Anyway** in System Settings → Privacy & Security.
- **Windows:** the `.exe` installer.
- **Linux:** the `.AppImage`. Make it executable with `chmod +x` and run it.

## Use it in the browser

Open [gridloc.dev/apps/voxlet](https://gridloc.dev/apps/voxlet/). Memos stay in that browser's own storage, on your machine. To open a folder of memos on disk, press **⌘O** (**Open Memo Folder…**). Chrome and Edge can record and edit in it; Firefox and Safari can only read it, so you can listen and search but not change it, and you pick it again each visit. **Use Memos in This Browser** goes back to the browser's storage.

## Run it from source

```bash
just setup     # install dependencies
just desktop   # the desktop app, keeping memos in a folder (iCloud Drive/Voxlet on a Mac with iCloud Drive, Documents/Voxlet otherwise)
just web       # the browser version on http://localhost:5173, keeping memos in that browser's own storage
```

## Install the desktop app

On macOS, `just install-desktop` packages the app and puts it in `/Applications`; the old copy goes to the Trash. If Voxlet is running, it asks first, quits it the normal way (a recording in progress is saved) and opens it again afterwards. `just package-desktop` builds a `.dmg` and `.zip` in `apps/desktop/release` instead. The build is signed ad hoc, so it runs on the Mac that built it.

## Run it on a NAS

```bash
just docker-build
```

Then start it with `compose.example.yaml` as a guide. The server keeps memos in the folder you mount and serves the web version on port 8812. See [Voxlet on a NAS](guides/nas.md) for the token, the settings and HTTPS, which browsers need before they let a page on another machine record.

## First run

The desktop app offers `iCloud Drive/Voxlet` as its memo folder the first time it starts on a Mac with iCloud Drive turned on, and `Documents/Voxlet` elsewhere; **Open Memo Folder…** (**⌘O**) picks another. Press **⌘N** to record. macOS asks once for the microphone. The memo appears at the top of the list as an audio file and a `.json` file in the folder, named by its date, time and title. Settings live with the app on each device, not in the folder.

To record what the computer plays (a video, or the other side of a call), choose it in the **Record from…** dropdown beside the record button (or **Record from** in Settings): **System Audio** or **Microphone + System Audio**. This needs macOS 14.2 or later, or Windows. macOS asks once for permission to record system audio; if you said no, **Open Privacy Settings** in the notice takes you to the place to change it. For calls, use headphones, so the microphone doesn't also pick up the speakers.
