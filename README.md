# Voxlet

Voice memos on plain audio files. Voxlet records from the microphone, lists your memos with their waveforms and plays them back, in the browser, as a desktop app or from a NAS. Every memo is an ordinary audio file in a folder you choose, so any other app can open it.

- **Record** with one key (⌘N), pause and resume, and see the level as you go. A crash or a lost microphone never loses what was recorded.
- **Find and play** from a keyboard-first list: Space plays, ← and → skip 15 seconds, ⌘F searches titles and transcripts.
- **Tidy**: rename, trim, file into folders and delete to Recently Deleted, with undo for each.
- **Your own machines**: transcribe with whisper.cpp, sync the folder with a NAS server, and script it with the `voxlet` command. Memos are Opus in WebM with a small JSON file beside each, named by date, time and title.

## Getting started

You need Node 22.18 or later and [just](https://github.com/casey/just).

```bash
just setup
```

```bash
just web
```

Open http://localhost:5173. Memos stay in that browser's own storage. For the desktop app, which keeps memos in a folder (Documents/Voxlet by default):

```bash
just desktop
```

## Learn more

- [Features](docs/features.md)
- [Controls](docs/controls.md)
- Guides: [NAS server](docs/guides/nas.md), [transcription](docs/guides/transcription.md), [the voxlet command](docs/guides/cli.md)
- [Product spec](docs/plans/prd.md) and [the plan to 1.0](docs/plans/1-voxlet-1.0.md)
- [CHANGELOG](CHANGELOG.md)

## License

MIT. See [LICENSE](LICENSE).
