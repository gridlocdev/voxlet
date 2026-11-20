# The voxlet command

`voxlet` works on a memo folder from the terminal, with the same rules as the app: renames keep the audio, details and transcript together, deletes go to Recently Deleted, and a memo another app changed meanwhile is left alone (exit code 3).

## Install

```bash
just build-cli
```

Then run `node apps/cli/bin/voxlet.mjs`, or link it onto your `PATH`. `just voxlet <args>` builds and runs it in one go.

## Commands

Name the memo folder with `--dir <path>` or `VOXLET_DIR`. Name a memo by its id (from `voxlet list`) or by its title when no other memo has it.

| Command | What it does |
| --- | --- |
| `voxlet list [--folder <f>] [--json]` | Every memo: id, date, length, a `T` when it has a transcript, title and folder. |
| `voxlet show <memo> [--json]` | Its details and transcript. |
| `voxlet search <words…> [--json]` | Memos whose title or transcript has every word, whatever the case or accents. |
| `voxlet rename <memo> <title>` | Renames it and its files. |
| `voxlet move <memo> <folder>` | Moves it into a folder; `""` moves it to Unfiled. |
| `voxlet delete <memo>` | Moves it to Recently Deleted, where it stays 30 days. |
| `voxlet recover <memo>` | Brings it back from Recently Deleted. |
| `voxlet trim <memo> --start <s> --end <s>` | Keeps the part between, in seconds. WebM memos only; the old audio goes to Recently Deleted. |
| `voxlet transcribe <memo>` or `--all-untranscribed` | Transcribes with whisper.cpp (see [transcription](transcription.md)). |
| `voxlet import <file…> [--folder <f>]` | Copies audio in. A `YYYY-MM-DD HHmm Title` name gives the date and title; otherwise the file's modified time and name. |

Exit codes: 0 done, 1 error, 2 bad usage, 3 the memo changed somewhere else while the command ran.

For agents, [apps/cli/skill/SKILL.md](../../apps/cli/skill/SKILL.md) describes the same commands as a skill.
