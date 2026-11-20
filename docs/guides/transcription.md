# Transcription

Voxlet turns a memo's speech into text with [whisper.cpp](https://github.com/ggml-org/whisper.cpp), on your own machine. Nothing is sent anywhere, and Voxlet never downloads a model by itself. The transcript is saved beside the memo as `<memo>.txt`, and search reads it.

## What you need

- `whisper-cli`, from whisper.cpp.
- `ffmpeg`, which turns the memo's audio into the 16 kHz WAV whisper reads.
- A whisper model file (`ggml-*.bin`). `ggml-large-v3-turbo.bin` is a good default; smaller models such as `ggml-base.en.bin` are faster and less accurate.

On a Mac with Homebrew, from the repo:

```bash
just install-transcription
```

```bash
just download-model
```

`just download-model` fetches `ggml-large-v3-turbo.bin` (about 1.6 GB) into `~/.cache/voxlet`, where Voxlet finds it with no setting. `just download-model small` fetches `ggml-base.en.bin` (about 150 MB, English only); set its path in Settings, or in `VOXLET_WHISPER_MODEL`. A download that is cut short carries on where it stopped the next time.

Without the repo:

```bash
brew install whisper-cpp ffmpeg
```

```bash
mkdir -p ~/.cache/voxlet && curl -L -o ~/.cache/voxlet/ggml-large-v3-turbo.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin
```

## Where Voxlet looks

- `whisper-cli` and `ffmpeg`: the paths in Settings (desktop app), then `PATH`, then `/opt/homebrew/bin` and `/usr/local/bin`.
- The model: the path in Settings (desktop app), then `VOXLET_WHISPER_MODEL`, then `~/.cache/voxlet/ggml-large-v3-turbo.bin`. The NAS server also takes the first `ggml-*.bin` in `/models`.

If a piece is missing, **Transcribe** says "Transcription needs whisper-cli, ffmpeg and a model."

## Using it

- **Transcribe** (**⇧⌘T**) queues the selected memo. One memo is transcribed at a time; its row shows "Transcribing..." with moving dots, plus how far along it is for memos longer than 30 seconds (whisper reports once per 30 seconds of audio), and the others "Waiting to transcribe". **Cancel Transcription** (from ⌘K) stops it.
- The transcript shows under the player. **⌘F** finds memos by the words in their transcripts and marks those words.
- **Delete Transcript** (from ⌘K) removes it; **⌘Z** puts it back.
- Settings → **Transcribe new recordings automatically** transcribes each recording when it's saved.
- After a trim, the transcript stays, with "The transcript is from before the trim." until you transcribe again.

## Where it runs

- **Desktop app**: on your computer, in the app's main process.
- **NAS server**: on the server. Start it with `whisper-cli` and `ffmpeg` on its `PATH` (or set `VOXLET_WHISPER_CLI` and `VOXLET_FFMPEG`) and a model in `VOXLET_WHISPER_MODEL`. The server logs whether it found them. The Docker image doesn't include whisper.cpp yet.
- **A browser on its own** (no NAS server) can't transcribe: **Transcribe** says "Transcription needs the desktop app or the NAS server."
