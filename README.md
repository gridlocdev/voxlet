# Voxlet

Voxlet records voice memos and keeps each one as an ordinary audio file in a folder you choose, so any other app can open it. Use it in the browser, as a desktop app, or from a NAS on your own network.

![The Voxlet window: a sidebar with All Recordings, Unfiled and Recently Deleted; a list of three memos named Standup notes, Idea for the garden shed and Groceries for the weekend, each with its date, waveform and length; and the player below for the selected memo, with its waveform, play and skip buttons, Skip Silence and the speed menu.](docs/images/voxlet.webp)

- **One key to record.** **⌘N** starts and stops a recording, and a crash or a lost microphone never loses what was recorded.
- **Keyboard-first list.** **Space** plays, **←** and **→** skip 15 seconds, and **⌘F** searches titles and transcripts.
- **On your own machines.** Transcribe with whisper.cpp, sync with a NAS server, and script the folder with the `voxlet` command.

## Getting started

Download the desktop app for macOS, Windows or Linux from [Releases](https://github.com/gridlocdev/voxlet/releases), or use it in the browser at [gridloc.dev/apps/voxlet](https://gridloc.dev/apps/voxlet/).

To run it from source, you need Node 22.18 or later and [just](https://github.com/casey/just):

```bash
just setup && just desktop
```

See [Getting started](docs/getting-started.md) for the NAS server and the first run.

## Learn more

- [Features](docs/features.md) · [Controls](docs/controls.md) · [Transcription](docs/guides/transcription.md) · [NAS server](docs/guides/nas.md) · [The voxlet command](docs/guides/cli.md)
- [All documentation](docs/README.md) · [Working on the code](docs/development.md)

## License

[MIT](LICENSE)
