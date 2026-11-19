# Voxlet on a NAS

The NAS server serves Voxlet's web page and one memo folder to every browser on your network. It's a single Node file with no dependencies, and the Docker image runs it.

## With Docker

1. Copy `compose.example.yaml` to `compose.yaml` on the NAS.
2. Set `VOXLET_TOKEN` to a long random secret, and point the volume at your memo folder.
3. Run `docker compose up -d --build`, then open `http://<nas>:8812`. The page asks for the token once and keeps it in that browser.

The server answers IP addresses and `localhost` only. To browse by name, list the names in `VOXLET_HOSTS` (comma-separated).

## Without Docker

Build it with `just build-web build-server`, then run:

```bash
VOXLET_TOKEN=<secret> node apps/server/out/main.js --dir /path/to/memos
```

| Setting | Default | What it does |
| --- | --- | --- |
| `--dir`, `VOXLET_DIR` | (required) | The memo folder. |
| `--port`, `PORT` | 8812 | The port. |
| `VOXLET_HOST` | 0.0.0.0 | The address to listen on. |
| `VOXLET_TOKEN` | none | Every `/api` call needs it. Required unless `VOXLET_HOST` is a loopback address or `VOXLET_NO_AUTH=1`. |
| `VOXLET_NO_AUTH` | off | `1` drops the token, for a reverse proxy that already asks for a login. |
| `VOXLET_HOSTS` | none | Host names answered besides IP addresses and `localhost`. |
| `VOXLET_STATIC` | the built client | The web client to serve; empty serves the API only. |

## Recording needs HTTPS

Browsers only let a page use the microphone over `https:` or on `localhost`. Over plain `http:` from another machine, Voxlet lists and plays memos but the record button is off. To record, put the server behind a reverse proxy with a certificate (the NAS's own, Caddy or nginx), and add its name to `VOXLET_HOSTS`.

## What it keeps safe

Every path stays inside the memo folder, symlinks included. Uploads are capped at 1 GB per file. Saves are atomic and carry the file's version, so two browsers can't overwrite each other without being asked.
