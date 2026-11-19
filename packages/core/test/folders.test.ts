import { describe, expect, it } from 'vitest';
import { buildMemos, folderName, freeFolderName, planMove, readMetadata } from '../src/index.ts';

const META = JSON.stringify({
  voxlet: 1,
  id: 'm_20261119T143201Z_000001',
  title: 'Idea',
  created: '2026-11-19T14:32:01.000Z',
  durationMs: 4200,
  audio: '2026-11-19 1432 Idea.webm',
  mime: 'audio/webm',
  peaks: '',
  transcript: null,
  modified: '2026-11-19T14:32:01.000Z',
});
const NOW = new Date('2026-11-19T15:00:00Z');

function idea() {
  const paths = ['2026-11-19 1432 Idea.webm', '2026-11-19 1432 Idea.json', '2026-11-19 1432 Idea.txt'];
  const [memo] = buildMemos(
    paths.map((path) => ({ path, modified: 1 })),
    new Map([['2026-11-19 1432 Idea.json', META]]),
  );
  return memo!;
}

describe('folders (PRD §11)', () => {
  it('makes a typed name safe for the disk, and never hidden', () => {
    expect(folderName('  Work  stuff ')).toBe('Work stuff');
    expect(folderName('a/b:c')).toBe('a-b-c');
    expect(folderName('..secret')).toBe('secret');
    expect(folderName('   ')).toBeNull();
  });

  it('numbers a name already in use, whatever the case', () => {
    expect(freeFolderName('New Folder', ['new folder', 'New Folder 2'])).toBe('New Folder 3');
    expect(freeFolderName('Work', ['Home'])).toBe('Work');
  });

  it('moves the audio, the transcript, then the metadata, numbering a taken name', () => {
    const plan = planMove(idea(), 'Work', new Set(['2026-11-19 1432 idea']), NOW)!;
    expect(plan.moves).toEqual([
      { from: '2026-11-19 1432 Idea.webm', to: 'Work/2026-11-19 1432 Idea 2.webm' },
      { from: '2026-11-19 1432 Idea.txt', to: 'Work/2026-11-19 1432 Idea 2.txt' },
    ]);
    expect(plan.metaPath).toBe('Work/2026-11-19 1432 Idea 2.json');
    const read = readMetadata(plan.metaText);
    expect(read.kind === 'ok' && read.meta).toMatchObject({
      audio: '2026-11-19 1432 Idea 2.webm',
      title: 'Idea',
      modified: NOW.toISOString(),
    });
    expect(planMove(idea(), '', new Set(), NOW)).toBeNull();
  });
});
