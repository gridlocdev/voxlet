/**
 * Transcribing a memo's audio with whisper.cpp (PRD §15), for the NAS server and the CLI:
 * finding `whisper-cli`, `ffmpeg` and a model, then converting the audio to 16 kHz mono WAV and reading the JSON
 * whisper writes. Temp files go in the system's temp folder and are removed afterwards.
 */
import {
  spawn,
  type ChildProcess,
  type ChildProcessByStdio,
  type SpawnOptionsWithStdioTuple,
  type StdioNull,
  type StdioPipe,
} from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { modelName, readWhisperJson, whisperProgress } from '@voxlet/core';

/** Paths set in Settings; empty or left out means "look for it". */
export interface WhisperSettings {
  readonly whisperCli?: string | undefined;
  readonly ffmpeg?: string | undefined;
  readonly model?: string | undefined;
}

export interface WhisperTools {
  readonly whisperCli: string;
  readonly ffmpeg: string;
  readonly model: string;
}

export type WhisperFind =
  | { readonly ok: true; readonly tools: WhisperTools }
  | { readonly ok: false; readonly missing: readonly ('whisper-cli' | 'ffmpeg' | 'model')[] };

export interface WhisperTranscript {
  readonly text: string;
  readonly language: string;
  /** The model's file name without `.bin`, for the metadata (§3.2). */
  readonly model: string;
}

export interface WhisperRun {
  /** 0 to 100, from whisper-cli's progress lines. */
  readonly onProgress?: (percent: number) => void;
  /** Cancel Transcription: stops the running tool. */
  readonly signal?: AbortSignal;
}

/** Where Homebrew puts tools, looked at after `PATH` (§15). */
const TOOL_DIRS = ['/opt/homebrew/bin', '/usr/local/bin'];
const DEFAULT_MODEL = 'ggml-large-v3-turbo.bin';

const runnable = (file: string) =>
  access(file, constants.X_OK).then(
    () => true,
    () => false,
  );
const readable = (file: string) =>
  access(file, constants.R_OK).then(
    () => true,
    () => false,
  );

/** On Windows a program's file name ends in one of these, looked for in this order; elsewhere it has none. */
const WINDOWS_PROGRAMS = ['.exe', '.cmd', '.bat'];

/** A tool's name as the user knows it: `whisper-cli`, not `whisper-cli.cmd` or `whisper-cli.exe`. */
export function toolName(file: string): string {
  const name = path.basename(file);
  const ext = path.extname(name).toLowerCase();
  return WINDOWS_PROGRAMS.includes(ext) ? name.slice(0, -ext.length) : name;
}
/** Programs Windows runs through cmd.exe. */
const BATCH_FILE = /\.(cmd|bat)$/i;
/** What cmd.exe reads as more than a letter, escaped with `^` so it reads them as letters. */
const CMD_SPECIAL = /([()\][%!^"`<>&|;, *?])/g;

/** The file names to look for a tool by: `ffmpeg`, or on Windows `ffmpeg.exe`, `ffmpeg.cmd` and `ffmpeg.bat`. */
export function programNames(name: string, platform: NodeJS.Platform = process.platform): string[] {
  return platform === 'win32' ? WINDOWS_PROGRAMS.map((ext) => name + ext) : [name];
}

/**
 * The line cmd.exe runs for a batch file and its arguments: each argument quoted as a program reads it, then every
 * character cmd.exe would act on escaped, so a path with spaces, `&` or `%` arrives as it was.
 */
export function batchCommandLine(file: string, args: readonly string[]): string {
  const quoted = (arg: string) =>
    `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`.replace(CMD_SPECIAL, '^$1');
  return [file.replace(CMD_SPECIAL, '^$1'), ...args.map(quoted)].join(' ');
}

async function findTool(
  set: string | undefined,
  name: string,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  if (set) return (await runnable(set)) ? set : null;
  const dirs = [...(env.PATH ?? '').split(path.delimiter).filter(Boolean), ...TOOL_DIRS];
  for (const dir of dirs) {
    for (const program of programNames(name)) {
      const file = path.join(dir, program);
      if (await runnable(file)) return file;
    }
  }
  return null;
}

async function findModel(
  set: string | undefined,
  env: NodeJS.ProcessEnv,
  modelDir?: string,
): Promise<string | null> {
  if (set) return (await readable(set)) ? set : null;
  const candidates = [
    env.VOXLET_WHISPER_MODEL,
    path.join(env.HOME || homedir(), '.cache', 'voxlet', DEFAULT_MODEL),
  ];
  for (const file of candidates) if (file && (await readable(file))) return file;
  if (!modelDir) return null;
  const names = await readdir(modelDir).then(
    (n) => n.filter((f) => /^ggml-.*\.bin$/i.test(f)).sort(),
    (): string[] => [],
  );
  const preferred = names.includes(DEFAULT_MODEL) ? DEFAULT_MODEL : names[0];
  return preferred ? path.join(modelDir, preferred) : null;
}

/**
 * Finds the tools: Settings' paths, else `PATH`, else Homebrew's folders; the model from Settings, else
 * `VOXLET_WHISPER_MODEL`, else `~/.cache/voxlet/ggml-large-v3-turbo.bin`, else a `ggml-*.bin` in `modelDir` (the
 * server's `/models`).
 */
export async function findWhisper(
  settings: WhisperSettings,
  env: NodeJS.ProcessEnv = process.env,
  modelDir?: string,
): Promise<WhisperFind> {
  const [whisperCli, ffmpeg, model] = await Promise.all([
    findTool(settings.whisperCli, 'whisper-cli', env),
    findTool(settings.ffmpeg, 'ffmpeg', env),
    findModel(settings.model, env, modelDir),
  ]);
  if (whisperCli && ffmpeg && model) return { ok: true, tools: { whisperCli, ffmpeg, model } };
  const missing: ('whisper-cli' | 'ffmpeg' | 'model')[] = [];
  if (!whisperCli) missing.push('whisper-cli');
  if (!ffmpeg) missing.push('ffmpeg');
  if (!model) missing.push('model');
  return { ok: false, missing };
}

/** Starts a tool. Windows runs a batch file only through cmd.exe, so one is given to it with its arguments escaped. */
function start(file: string, args: readonly string[]): ChildProcessByStdio<null, Readable, Readable> {
  const options: SpawnOptionsWithStdioTuple<StdioNull, StdioPipe, StdioPipe> = {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  };
  if (process.platform !== 'win32' || !BATCH_FILE.test(file)) return spawn(file, args, options);
  const line = batchCommandLine(file, args);
  const shell = process.env.ComSpec ?? 'cmd.exe';
  return spawn(shell, ['/d', '/s', '/c', `"${line}"`], { ...options, windowsVerbatimArguments: true });
}

/** Stops a tool. On Windows that takes the programs it started too: a batch file's program outlives cmd.exe. */
function stop(child: ChildProcess) {
  if (process.platform !== 'win32' || child.pid === undefined) {
    child.kill('SIGTERM');
    return;
  }
  spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true });
}

/** Runs a tool to the end; rejects with its last lines of output when it fails. */
function run(file: string, args: readonly string[], options: WhisperRun): Promise<void> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) return reject(new Error('Transcription was cancelled.'));
    const child = start(file, args);
    const tail: string[] = [];
    let partial = '';
    const read = (chunk: Buffer) => {
      const lines = (partial + chunk.toString('utf8')).split(/\r?\n|\r/);
      partial = lines.pop() ?? '';
      for (const line of lines) {
        const percent = whisperProgress(line);
        if (percent !== null) options.onProgress?.(percent);
        else if (line.trim()) tail.push(line.trim());
        if (tail.length > 5) tail.shift();
      }
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    const abort = () => {
      stop(child);
      // Don't wait for the tool's own children to let go of its output.
      reject(new Error('Transcription was cancelled.'));
    };
    options.signal?.addEventListener('abort', abort, { once: true });
    child.on('error', (e) => {
      options.signal?.removeEventListener('abort', abort);
      reject(e);
    });
    child.on('close', (code) => {
      options.signal?.removeEventListener('abort', abort);
      if (options.signal?.aborted) reject(new Error('Transcription was cancelled.'));
      else if (code === 0) resolve();
      else reject(new Error(`${toolName(file)} failed: ${tail.join(' ') || `exit code ${code}`}`));
    });
  });
}

/** Transcribes `audio` (an absolute path) with the tools found by findWhisper. */
export async function transcribeAudio(
  audio: string,
  tools: WhisperTools,
  options: WhisperRun = {},
): Promise<WhisperTranscript> {
  const dir = await mkdtemp(path.join(tmpdir(), 'voxlet-whisper-'));
  try {
    const wav = path.join(dir, 'audio.wav');
    const out = path.join(dir, 'transcript');
    await run(
      tools.ffmpeg,
      [
        '-nostdin',
        '-loglevel',
        'error',
        '-y',
        '-i',
        audio,
        '-ar',
        '16000',
        '-ac',
        '1',
        '-c:a',
        'pcm_s16le',
        wav,
      ],
      options,
    );
    options.onProgress?.(0);
    await run(
      tools.whisperCli,
      ['-m', tools.model, '-f', wav, '-l', 'auto', '-oj', '-of', out, '-pp'],
      options,
    );
    const result = readWhisperJson(await readFile(`${out}.json`, 'utf8'));
    if (!result) throw new Error('whisper-cli wrote something Voxlet can’t read.');
    return { ...result, model: modelName(tools.model) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
