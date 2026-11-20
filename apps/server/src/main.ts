/**
 * `voxlet-server`: the NAS server (PRD §19). Settings come from flags or the environment, so it drops into Docker:
 *   --dir, VOXLET_DIR        the memo folder (required)
 *   --port, PORT             port (default 8812)
 *   VOXLET_HOST              address to listen on (default 0.0.0.0)
 *   VOXLET_TOKEN             every /api call needs `Authorization: Bearer <token>`; required unless VOXLET_HOST is
 *                            a loopback address or VOXLET_NO_AUTH=1 (a reverse proxy in front asks for a login)
 *   VOXLET_HOSTS             host names answered besides IP addresses and localhost, comma-separated
 *   VOXLET_STATIC            the built web client (default ../../web/dist from this file); empty serves the API only
 *   VOXLET_WHISPER_CLI, VOXLET_FFMPEG, VOXLET_WHISPER_MODEL
 *                            transcription (§15): the tools' paths (default: found on PATH) and the model (default:
 *                            a ggml-*.bin in /models); without all three the server doesn't transcribe
 */
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { findWhisper } from '@voxlet/node-files';
import { bindAuthProblem, parseHosts } from './guard.ts';
import { createServer, defaultStaticDir } from './server.ts';
import pkg from '../package.json' with { type: 'json' };

const env = process.env;
const { values } = parseArgs({
  options: { dir: { type: 'string' }, port: { type: 'string' } },
  allowPositionals: false,
});

const dir = values.dir ?? env.VOXLET_DIR;
if (!dir) {
  console.error('Give the memo folder: --dir /path/to/memos, or VOXLET_DIR.');
  process.exit(2);
}
if (!(await stat(dir).catch(() => null))?.isDirectory()) {
  console.error(`The memo folder ${dir} isn’t there.`);
  process.exit(1);
}
const port = Number(values.port ?? env.PORT ?? 8812);
const host = env.VOXLET_HOST ?? '0.0.0.0';
const token = env.VOXLET_TOKEN || null;
const problem = bindAuthProblem(host, token, env.VOXLET_NO_AUTH === '1');
if (problem) {
  console.error(problem);
  process.exit(1);
}
const staticDir =
  env.VOXLET_STATIC === ''
    ? null
    : env.VOXLET_STATIC !== undefined
      ? path.resolve(env.VOXLET_STATIC)
      : defaultStaticDir(import.meta.url);

const found = await findWhisper(
  { whisperCli: env.VOXLET_WHISPER_CLI, ffmpeg: env.VOXLET_FFMPEG, model: env.VOXLET_WHISPER_MODEL },
  env,
  '/models',
);
const server = createServer({
  whisper: found.ok ? found.tools : null,
  dir: path.resolve(dir),
  staticDir,
  token,
  allowedHosts: parseHosts(env.VOXLET_HOSTS),
  version: pkg.version,
});
server.listen(port, host, () => {
  console.log(`Voxlet is serving ${path.resolve(dir)} on http://${host}:${port}`);
  if (!token) console.log('No VOXLET_TOKEN: only this machine or a reverse proxy should reach it.');
  console.log(
    found.ok
      ? `Transcribing with ${found.tools.model}.`
      : `Not transcribing: no ${found.missing.join(', ')} found.`,
  );
});
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => server.close(() => process.exit(0)));
