import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { batchCommandLine, findWhisper, programNames, toolName, transcribeAudio } from '../src/index.ts';

const FAKE = fileURLToPath(new URL('../../../test/fake-whisper', import.meta.url));
// The stand-ins are shell scripts, and batch files on Windows.
const EXT = process.platform === 'win32' ? '.cmd' : '';
const tools = {
  whisperCli: path.join(FAKE, `whisper-cli${EXT}`),
  ffmpeg: path.join(FAKE, `ffmpeg${EXT}`),
  model: path.join(FAKE, 'ggml-fake.bin'),
};
let dir = '';
const audio = () => {
  dir = mkdtempSync(path.join(tmpdir(), 'voxlet-whisper-test-'));
  const file = path.join(dir, 'memo.webm');
  writeFileSync(file, 'not really audio');
  return file;
};
const leftovers = () =>
  readdirSync(tmpdir()).filter((n) => n.startsWith('voxlet-whisper-') && !n.includes('test'));

afterEach(() => {
  delete process.env.FAKE_WHISPER_FAIL;
  delete process.env.FAKE_WHISPER_SLEEP;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('transcribing with whisper.cpp (PRD §15)', () => {
  it('finds the tools on PATH and the model in a folder, and says which are missing', async () => {
    // HOME is a folder with no model in it, so a model downloaded on this machine is never found instead.
    const env = { PATH: FAKE, HOME: '/nowhere' };
    expect(await findWhisper({}, env, FAKE)).toEqual({ ok: true, tools });
    expect(await findWhisper({ whisperCli: '/nowhere/whisper-cli' }, env, '/nowhere')).toEqual({
      ok: false,
      missing: ['whisper-cli', 'model'],
    });
    expect(await findWhisper({}, { ...env, VOXLET_WHISPER_MODEL: tools.model })).toEqual({
      ok: true,
      tools,
    });
  });

  it('looks for a tool by the names each system gives programs', () => {
    expect(programNames('ffmpeg', 'darwin')).toEqual(['ffmpeg']);
    expect(programNames('ffmpeg', 'linux')).toEqual(['ffmpeg']);
    expect(programNames('ffmpeg', 'win32')).toEqual(['ffmpeg.exe', 'ffmpeg.cmd', 'ffmpeg.bat']);
  });

  it('names a failing tool as the user knows it, without the extension Windows runs it by', () => {
    expect(toolName('/usr/local/bin/whisper-cli')).toBe('whisper-cli');
    expect(toolName(path.join('C:', 'tools', 'whisper-cli.cmd'))).toBe('whisper-cli');
    expect(toolName(path.join('C:', 'tools', 'whisper-cli.EXE'))).toBe('whisper-cli');
    expect(toolName('/opt/whisper.cpp/main.sh')).toBe('main.sh');
  });

  it('gives cmd.exe a batch file’s arguments so they arrive as they were', () => {
    const line = batchCommandLine(String.raw`C:\Fake tools\whisper-cli.cmd`, [
      '-of',
      String.raw`C:\Temp\a & b%x%\out`,
      'say "hi"\\',
    ]);
    expect(line).toBe(
      String.raw`C:\Fake^ tools\whisper-cli.cmd ^"-of^" ^"C:\Temp\a^ ^&^ b^%x^%\out^" ^"say^ \^"hi\^"\\^"`,
    );
  });

  it('converts, runs whisper, reports progress and reads the text; no temp files are left', async () => {
    const before = leftovers();
    const progress: number[] = [];
    const result = await transcribeAudio(audio(), tools, { onProgress: (p) => progress.push(p) });
    expect(result).toEqual({
      text: 'Remember the blue umbrella.\nCafé on Friday at noon.\n',
      language: 'en',
      model: 'ggml-fake',
    });
    expect(progress).toEqual([0, 0, 40, 80, 100]);
    expect(leftovers()).toEqual(before);
  });

  it('says why when whisper fails, and stops when cancelled', { timeout: 10_000 }, async () => {
    process.env.FAKE_WHISPER_FAIL = '1';
    await expect(transcribeAudio(audio(), tools)).rejects.toThrow(
      'whisper-cli failed: error: failed to read the model',
    );
    delete process.env.FAKE_WHISPER_FAIL;
    process.env.FAKE_WHISPER_SLEEP = '2';
    const stop = new AbortController();
    let abortedAt = 0;
    const running = transcribeAudio(path.join(dir, 'memo.webm'), tools, {
      signal: stop.signal,
      onProgress: (p) => {
        if (p !== 40) return;
        abortedAt = Date.now();
        stop.abort();
      },
    });
    await expect(running).rejects.toThrow('cancelled');
    expect(Date.now() - abortedAt, 'it stops at once').toBeLessThan(500);
  });
});
