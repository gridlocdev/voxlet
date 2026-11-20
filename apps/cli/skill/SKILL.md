---
name: voxlet
description: Work with a folder of Voxlet voice memos from the terminal - list, show, search (titles and transcripts), rename, move into folders, delete to Recently Deleted and recover, trim, transcribe with whisper.cpp, and import audio - through the `voxlet` CLI, which keeps the memo files and their details in step the way the app does. Use when asked to find, tidy, file, rename, transcribe or import voice memos in a Voxlet memo folder.
---

# Voxlet CLI

A Voxlet memo folder holds one audio file per memo (`YYYY-MM-DD HHmm Title.webm`, or `.m4a`, `.ogg`, `.mp3`, `.wav`), a `.json` with its details beside it, and a `.txt` when it has a transcript. Subfolders are folders. `.voxlet/trash` is Recently Deleted.

Change memos only with `voxlet`, never by renaming, moving or deleting the files yourself: the CLI renames the audio, the details and the transcript together, checks that nothing changed meanwhile, and moves what it removes to Recently Deleted.

## Setup

Name the folder once per command with `--dir <path>`, or set `VOXLET_DIR`.

## Reading

```bash
voxlet list --json                  # every memo
voxlet list --folder Work --json    # one folder's ("" for Unfiled)
voxlet show <id|title> --json       # details and the transcript text
voxlet search budget meeting --json # every word must match the title or transcript, any case or accents
```

`list` and `search` give `id`, `title`, `folder`, `created`, `durationMs`, `audio`, `status` and `transcript` (true when there is one). Use `--json` and read the fields: the plain output is for people.

## Changing

```bash
voxlet rename <id|title> "New title"
voxlet move <id|title> Work         # "" moves it to Unfiled
voxlet delete <id|title>            # to Recently Deleted, kept 30 days
voxlet recover <id|title>
voxlet trim <id|title> --start 4.5 --end 61   # seconds; WebM only; the old audio goes to Recently Deleted
voxlet transcribe <id|title>
voxlet transcribe --all-untranscribed [--folder <f>]
voxlet import ~/Downloads/*.m4a [--folder <f>]
```

- Name memos by **id** whenever you have it. A title works only when exactly one memo has it; otherwise the CLI lists the ids and exits 1.
- `transcribe` needs `whisper-cli` and `ffmpeg` on `PATH` (or `VOXLET_WHISPER_CLI`, `VOXLET_FFMPEG`) and a model in `VOXLET_WHISPER_MODEL` or `~/.cache/voxlet/ggml-large-v3-turbo.bin`. It can take minutes per memo; progress goes to stderr.
- `import` takes the date and time from a `YYYY-MM-DD HHmm Title` file name, else from the file's modified time.
- Ask the user before `delete`, `trim` or anything that touches many memos at once.

## Exit codes

| Code | Meaning | What to do |
| --- | --- | --- |
| 0 | Done |  |
| 1 | Error (no such memo, a name two memos share, missing tools) | Read stderr and fix the input. |
| 2 | Bad usage | Run `voxlet --help`. |
| 3 | The memo changed somewhere else while the command ran; nothing was written | Run `voxlet show` again, then retry. |
