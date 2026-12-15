import { describe, expect, it } from 'vitest';
import {
  baseNameFor,
  freeFolderName,
  buildMemos,
  computePeaks,
  formatDuration,
  formatListDate,
  fromBase64,
  levelByte,
  metadataPaths,
  newMemoFiles,
  newMemoId,
  newTitle,
  readMetadata,
  splitPath,
  takenBases,
  titleForName,
  titleOfBase,
  toBase64,
  writeMetadata,
  type FolderFile,
} from '../src/index.ts';

const stamp = { year: 2026, month: 11, day: 19, hour: 14, minute: 32 };

describe('names (PRD §3.1)', () => {
  it('makes a base name from the start time and the title', () => {
    expect(baseNameFor(stamp, 'Grocery list', new Set())).toBe('2026-11-19 1432 Grocery list');
  });

  it('numbers a base name that is taken, ignoring case', () => {
    const taken = new Set(['2026-11-19 1432 grocery list', '2026-11-19 1432 grocery list 2']);
    expect(baseNameFor(stamp, 'Grocery list', taken)).toBe('2026-11-19 1432 Grocery list 3');
  });

  it('counts a name listed from the disk in another Unicode form as taken', () => {
    // macOS lists “Café” with the accent as its own character; the same title typed has it joined to the “e”.
    const taken = takenBases(['2026-11-19 1432 Cafe\u0301.webm'], '');
    expect(baseNameFor(stamp, 'Caf\u00e9', taken)).toBe('2026-11-19 1432 Caf\u00e9 2');
    expect(freeFolderName('Caf\u00e9', ['Cafe\u0301'])).toBe('Caf\u00e9 2');
  });

  it('replaces characters files can’t hold and cuts long titles', () => {
    expect(titleForName('a/b\\c:d*e?f"g<h>i|j\u0001k')).toBe('a-b-c-d-e-f-g-h-i-j-k');
    expect([...titleForName('x'.repeat(300))]).toHaveLength(80);
    // A file name holds 255 bytes: 80 emoji (320 bytes) or accented letters stored decomposed are cut shorter.
    const bytes = (s: string) => new TextEncoder().encode(s.normalize('NFD')).length;
    expect(bytes(titleForName('🎙'.repeat(80)))).toBe(148);
    expect(bytes(titleForName('é'.repeat(80)))).toBeLessThanOrEqual(150);
    expect(
      bytes(`2026-11-19 1432 ${titleForName('🎙'.repeat(80))} 99 (before trim 2026-11-19-150000) (99).webm`),
    ).toBeLessThan(255);
    expect(titleForName('...')).toBe('New Recording');
  });

  it('numbers new titles like Voice Memos', () => {
    expect(newTitle([])).toBe('New Recording');
    expect(newTitle(['New Recording', 'new recording 2'])).toBe('New Recording 3');
  });

  it('reads a title back from a base name', () => {
    expect(titleOfBase('2026-11-19 1432 Grocery list')).toBe('Grocery list');
    expect(titleOfBase('Voice 017')).toBe('Voice 017');
  });

  it('splits paths', () => {
    expect(splitPath('Work/2026-11-19 1432 A.b.WEBM')).toEqual({
      folder: 'Work',
      base: '2026-11-19 1432 A.b',
      ext: 'webm',
    });
  });
});

describe('metadata (PRD §3.2)', () => {
  const files = newMemoFiles(
    {
      startedAt: new Date('2026-11-19T14:32:01.512Z'),
      stamp,
      title: 'Grocery list',
      mime: 'audio/webm;codecs=opus',
      durationMs: 48210.4,
      peaks: 'AAEC',
      random: 0xa3f9c2,
      folder: '',
    },
    new Set(),
  );

  it('makes ids from the start time and random digits', () => {
    expect(newMemoId(new Date('2026-11-19T14:32:01.512Z'), 0xa3f9c2)).toBe('m_20261119T143201Z_a3f9c2');
    expect(files.meta.id).toBe('m_20261119T143201Z_a3f9c2');
  });

  it('writes the new memo’s files beside each other', () => {
    expect(files.audioPath).toBe('2026-11-19 1432 Grocery list.webm');
    expect(files.metaPath).toBe('2026-11-19 1432 Grocery list.json');
    expect(files.meta.durationMs).toBe(48210);
    expect(files.metaText.endsWith('}\n')).toBe(true);
  });

  it('round-trips, keeping keys it doesn’t know', () => {
    const text = files.metaText.replace('"voxlet": 1,', '"voxlet": 1,\n  "colour": "red",');
    const read = readMetadata(`\uFEFF${text}`);
    expect(read.kind).toBe('ok');
    if (read.kind !== 'ok') return;
    expect(read.meta.extra).toEqual({ colour: 'red' });
    expect(readMetadata(writeMetadata(read.meta))).toEqual(read);
  });

  it('keeps what a memo was recorded from, and a source it doesn’t know as an unknown key (§5.5)', () => {
    const system = newMemoFiles(
      {
        startedAt: new Date('2026-11-19T14:32:01.512Z'),
        stamp,
        title: 'Call',
        mime: 'audio/webm;codecs=opus',
        durationMs: 1000,
        peaks: '',
        random: 1,
        folder: '',
        source: 'system',
      },
      new Set(),
    );
    expect(system.metaText).toContain('"source": "system"');
    const read = readMetadata(system.metaText);
    expect(read).toMatchObject({ kind: 'ok', meta: { source: 'system' } });
    expect(files.metaText).not.toContain('"source"');
    const odd = readMetadata(system.metaText.replace('"system"', '"radio"'));
    expect(odd.kind).toBe('ok');
    if (odd.kind !== 'ok') return;
    expect(odd.meta.source).toBeUndefined();
    expect(odd.meta.extra).toEqual({ source: 'radio' });
    expect(writeMetadata(odd.meta)).toContain('"source": "radio"');
  });

  it('reads times another tool wrote with an offset as the same instant in UTC', () => {
    const text = JSON.stringify({
      voxlet: 1,
      id: 'm1',
      audio: 'a.webm',
      created: '2026-11-19T15:32:01+01:00',
      modified: '2026-11-19T10:00:00.5-05:00',
    });
    const read = readMetadata(text);
    expect(read).toMatchObject({
      kind: 'ok',
      meta: { created: '2026-11-19T14:32:01.000Z', modified: '2026-11-19T15:00:00.500Z' },
    });
    expect(readMetadata(text.replace('+01:00', '+1')).kind).toBe('corrupt');
  });

  it('refuses a newer format and anything that isn’t a memo', () => {
    expect(readMetadata('{"voxlet": 2}')).toEqual({ kind: 'newer', version: 2 });
    for (const bad of ['', 'null', '[]', '"x"', '{"voxlet":1}', '{"voxlet":1,"id":"a","audio":"x/y.webm"}'])
      expect(readMetadata(bad).kind).toBe('corrupt');
  });
});

describe('buildMemos (PRD §3.1, §3.4)', () => {
  const meta = (id: string, title: string, created: string, audio: string) =>
    writeMetadata({
      id,
      title,
      created,
      durationMs: 1000,
      audio,
      mime: 'audio/webm',
      peaks: '',
      transcript: null,
      modified: created,
      extra: {},
    });
  const file = (path: string): FolderFile => ({ path, modified: 0 });

  it('pairs metadata with its audio, newest first, and skips hidden and deep paths', () => {
    const files = [
      file('2026-11-18 0900 Old.webm'),
      file('2026-11-18 0900 Old.json'),
      file('Work/2026-11-19 1000 New.webm'),
      file('Work/2026-11-19 1000 New.json'),
      file('Work/2026-11-19 1000 New.txt'),
      file('.voxlet/trash/x.webm'),
      file('Work/Deep/y.webm'),
    ];
    expect(metadataPaths(files)).toEqual(['2026-11-18 0900 Old.json', 'Work/2026-11-19 1000 New.json']);
    const memos = buildMemos(
      files,
      new Map([
        [
          '2026-11-18 0900 Old.json',
          meta('m_old', 'Old', '2026-11-18T09:00:00.000Z', '2026-11-18 0900 Old.webm'),
        ],
        [
          'Work/2026-11-19 1000 New.json',
          meta('m_new', 'New', '2026-11-19T10:00:00.000Z', '2026-11-19 1000 New.webm'),
        ],
      ]),
    );
    expect(memos.map((m) => [m.key, m.folder, m.status, m.transcriptPath])).toEqual([
      ['m_new', 'Work', 'ok', 'Work/2026-11-19 1000 New.txt'],
      ['m_old', '', 'ok', null],
    ]);
  });

  it('shows audio without metadata, metadata without audio, and unreadable metadata', () => {
    const memos = buildMemos(
      [file('2026-01-02 0304 Loose.m4a'), file('Gone.json'), file('Bad.json'), file('Bad.webm')],
      new Map([
        ['Gone.json', meta('m_gone', 'Gone', '2026-01-01T00:00:00.000Z', 'Gone.webm')],
        ['Bad.json', '{ nope'],
      ]),
    );
    const byTitle = new Map(memos.map((m) => [m.title, m]));
    expect(byTitle.get('Loose')).toMatchObject({
      status: 'no-metadata',
      audioPath: '2026-01-02 0304 Loose.m4a',
    });
    expect(byTitle.get('Gone')).toMatchObject({ status: 'audio-missing', audioPath: null });
    expect(byTitle.get('Bad')).toMatchObject({ status: 'unreadable', audioPath: 'Bad.webm' });
    expect(memos).toHaveLength(3);
  });

  it('finds audio whose name the folder lists in the other Unicode form', () => {
    // Safari's storage gives “Café” back with the accent as its own character; the metadata has it as written.
    const listed = 'Cafe\u0301.webm';
    const memos = buildMemos(
      [file(listed), file('Cafe\u0301.json')],
      new Map([['Cafe\u0301.json', meta('m_cafe', 'Café', '2026-01-01T00:00:00.000Z', 'Caf\u00e9.webm')]]),
    );
    expect(memos.map((m) => [m.key, m.status, m.audioPath])).toEqual([['m_cafe', 'ok', listed]]);
  });

  it('gives a copied metadata file its own key and leaves the audio with its owner', () => {
    const text = meta('m_same', 'Talk', '2026-01-01T00:00:00.000Z', 'Talk.webm');
    const memos = buildMemos(
      [file('Copy of Talk.json'), file('Talk.webm'), file('Talk.json')],
      new Map([
        ['Copy of Talk.json', text],
        ['Talk.json', text],
      ]),
    );
    expect(memos.map((m) => [m.metaPath, m.key, m.audioPath, m.status]).sort()).toEqual([
      ['Copy of Talk.json', 'Copy of Talk.json', null, 'audio-missing'],
      ['Talk.json', 'm_same', 'Talk.webm', 'ok'],
    ]);
    expect(memos.find((m) => m.key === 'Copy of Talk.json')?.problem).toBe(
      'Its audio belongs to another memo',
    );
  });

  it('lists the bases a folder already uses', () => {
    expect([...takenBases(['A.webm', 'A.json', 'Work/B.webm'], '')]).toEqual(['a']);
  });
});

describe('peaks (PRD §3.2)', () => {
  it('maps −60…0 dBFS to 0…255', () => {
    expect(levelByte(0)).toBe(0);
    expect(levelByte(1)).toBe(255);
    expect(levelByte(0.001)).toBe(0);
    expect(levelByte(Math.pow(10, -30 / 20))).toBe(128);
  });

  it('takes the loudest sample of each part', () => {
    const samples = new Float32Array(800);
    samples[401] = -1;
    const peaks = computePeaks(samples, 4);
    expect([...peaks]).toEqual([0, 0, 255, 0]);
  });

  it('round-trips base64', () => {
    for (const n of [0, 1, 2, 3, 400]) {
      const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 37) & 0xff);
      expect(fromBase64(toBase64(bytes))).toEqual(bytes);
    }
    expect(toBase64(Uint8Array.from([0xfb, 0xff]))).toBe('+/8=');
  });
});

describe('formatting (PRD §6.2)', () => {
  it('formats durations', () => {
    expect(formatDuration(48_210)).toBe('0:48');
    expect(formatDuration(725_000)).toBe('12:05');
    expect(formatDuration(3_729_000)).toBe('1:02:09');
  });

  it('formats list dates relative to now', () => {
    const now = new Date('2026-11-19T15:00:00Z');
    const f = (iso: string) => formatListDate(new Date(iso), now, 'en-GB', 'UTC');
    expect(f('2026-11-19T14:32:00Z')).toBe('Today 14:32');
    expect(f('2026-11-18T23:59:00Z')).toBe('Yesterday');
    expect(f('2026-11-14T10:00:00Z')).toBe('Saturday');
    expect(f('2026-11-12T10:00:00Z')).toBe('12 Nov 2026');
  });
});
