import { describe, expect, it, vi } from 'vitest';
import { writeMetadata } from '@voxlet/core';
import { webmFixture } from './webmFixture.ts';
import { Library, MemoChanged, MemoryStore } from '../src/index.ts';

const NOW = new Date('2026-11-19T15:00:00Z');
const info = { engine: 'whisper.cpp', model: 'ggml-base', language: 'en', at: NOW.toISOString() };

async function oneMemo() {
  const store = new MemoryStore();
  const library = new Library(store);
  const key = await library.save(
    {
      bytes: webmFixture(500),
      mime: 'audio/webm;codecs=opus',
      startedAt: new Date('2026-11-19T14:32:01Z'),
      durationMs: 10_000,
      peaks: '',
    },
    { timeZone: 'UTC', random: 1 },
  );
  return { store, library, key, memo: () => library.find(key)! };
}

describe('transcripts (PRD §15)', () => {
  it('writes the text file and the metadata, reads it into the library, and replaces it', async () => {
    const { store, library, key, memo } = await oneMemo();
    await library.setTranscript(memo(), { text: 'Buy milk.\n', info });
    expect(store.text('2026-11-19 1432 New Recording.txt')).toBe('Buy milk.\n');
    expect(memo().meta!.transcript).toEqual(info);
    expect(memo().transcriptPath).toBe('2026-11-19 1432 New Recording.txt');
    expect(library.transcripts.value.get(key)).toBe('Buy milk.\n');
    await library.setTranscript(memo(), { text: 'Buy eggs.\n', info });
    expect(library.transcripts.value.get(key)).toBe('Buy eggs.\n');
  });

  it('follows the memo through a rename', async () => {
    const { store, library, key, memo } = await oneMemo();
    await library.setTranscript(memo(), { text: 'Hello\n', info });
    await library.rename(memo(), 'Greeting', { now: NOW, timeZone: 'UTC' });
    expect(store.paths()).toContain('2026-11-19 1432 Greeting.txt');
    expect(library.transcripts.value.get(key)).toBe('Hello\n');
  });

  it('deletes it, and the copy puts it back', async () => {
    const { store, library, key, memo } = await oneMemo();
    await library.setTranscript(memo(), { text: 'Hello\n', info });
    const copy = await library.deleteTranscript(memo(), NOW);
    expect(copy).toEqual({ text: 'Hello\n', info });
    expect(store.paths().some((p) => p.endsWith('.txt'))).toBe(false);
    expect(memo().meta!.transcript).toBeNull();
    expect(library.transcripts.value.has(key)).toBe(false);
    await library.setTranscript(memo(), copy!);
    expect(library.transcripts.value.get(key)).toBe('Hello\n');
  });

  it('refuses when the memo changed elsewhere, and leaves no text file behind when a write fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { store, library, memo } = await oneMemo();
    store.touch(memo().metaPath!, writeMetadata({ ...memo().meta!, title: 'Theirs' }));
    await expect(library.setTranscript(memo(), { text: 'x\n', info })).rejects.toBeInstanceOf(MemoChanged);
    await library.refresh();
    store.failWrites.add(memo().metaPath!);
    await expect(library.setTranscript(memo(), { text: 'x\n', info })).rejects.toThrow('disk is full');
    expect(store.paths().some((p) => p.endsWith('.txt'))).toBe(false);
    vi.restoreAllMocks();
  });

  it('a trim keeps the transcript, marked, and Undo takes the mark off (§7)', async () => {
    const { library, memo } = await oneMemo();
    await library.setTranscript(memo(), { text: 'Hello\n', info });
    const untrim = await library.trim(memo(), 1000, 3000, { now: NOW, timeZone: 'UTC' });
    expect(memo().meta!.transcript).toEqual({ ...info, beforeTrim: true });
    await library.untrim(memo(), untrim, NOW);
    expect(memo().meta!.transcript).toEqual(info);
  });
});
