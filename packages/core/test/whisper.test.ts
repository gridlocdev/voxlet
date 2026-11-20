import { describe, expect, it } from 'vitest';
import {
  modelName,
  readMetadata,
  readWhisperJson,
  whisperProgress,
  wordRanges,
  searchWords,
  writeMetadata,
} from '../src/index.ts';

describe('whisper.cpp output (PRD §15)', () => {
  it('reads the text, one line per segment, and the language', () => {
    const json = JSON.stringify({
      result: { language: 'en' },
      transcription: [{ text: ' Buy milk.' }, { text: '  ' }, { text: ' And eggs.' }],
    });
    expect(readWhisperJson(json)).toEqual({ text: 'Buy milk.\nAnd eggs.\n', language: 'en' });
    expect(readWhisperJson(JSON.stringify({ transcription: [] }))).toEqual({ text: '', language: '' });
    expect(readWhisperJson('not json')).toBeNull();
    expect(readWhisperJson('{}')).toBeNull();
  });

  it('reads progress lines and model names', () => {
    expect(whisperProgress('whisper_print_progress_callback: progress =  40%')).toBe(40);
    expect(whisperProgress('[00:00.000 --> 00:02.000] Hello')).toBeNull();
    expect(modelName('/models/ggml-large-v3-turbo.bin')).toBe('ggml-large-v3-turbo');
    expect(modelName('C:\\m\\ggml-base.en.bin')).toBe('ggml-base.en');
  });

  it('keeps the trim mark on a transcript', () => {
    const text = JSON.stringify({
      voxlet: 1,
      id: 'm_1',
      created: '2026-11-19T14:32:01Z',
      audio: 'a.webm',
      transcript: {
        engine: 'whisper.cpp',
        model: 'm',
        language: 'en',
        at: '2026-11-19T14:40:00Z',
        beforeTrim: true,
      },
    });
    const read = readMetadata(text);
    if (read.kind !== 'ok') throw new Error(read.kind);
    expect(read.meta.transcript?.beforeTrim).toBe(true);
    expect(writeMetadata(read.meta)).toContain('"beforeTrim": true');
  });
});

describe('transcript highlights (PRD §16)', () => {
  it('finds every word, whatever the case and accents, in the text’s own indexes', () => {
    const text = 'Café at noon. CAFE again, café.';
    const ranges = wordRanges(searchWords('cafe'), text);
    expect(ranges.map(([a, b]) => text.slice(a, b))).toEqual(['Café', 'CAFE', 'café']);
  });

  it('merges overlapping words and keeps decomposed accents whole', () => {
    const text = 'Cafe\u0301 noon';
    expect(wordRanges(searchWords('café'), text)).toEqual([[0, 5]]);
    expect(wordRanges(searchWords('noo oon'), text)).toEqual([[6, 10]]);
    expect(wordRanges([], text)).toEqual([]);
  });
});
