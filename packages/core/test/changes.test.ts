import { describe, expect, it } from 'vitest';
import { TRASH_DIR, expiredTrash, readTrash, trashBaseFor, trashBases } from '../src/index.ts';

const NOW = new Date('2026-11-19T15:00:00Z');

describe('the trash’s layout (PRD §9)', () => {
  it('numbers a trash base already in use', () => {
    const taken = trashBases(['a.m4a', 'a.deleted.json', 'a (2).m4a']);
    expect(trashBaseFor('A', taken)).toBe('A (3)');
    expect(trashBaseFor('b', taken)).toBe('b');
  });

  it('lists a memo whose .deleted.json is missing as deleted from Unfiled now', () => {
    const [item] = readTrash(['2026-11-19 1432 Idea.m4a'], new Map(), NOW);
    expect(item).toMatchObject({
      folder: '',
      base: '2026-11-19 1432 Idea',
      title: 'Idea',
      deletedAt: NOW.toISOString(),
    });
    expect(item!.paths).toEqual([`${TRASH_DIR}/2026-11-19 1432 Idea.m4a`]);
  });

  it('reads where a memo came from, and drops a lone .deleted.json', () => {
    const texts = new Map([
      [
        `${TRASH_DIR}/x.deleted.json`,
        JSON.stringify({ folder: 'Work', base: 'y', deletedAt: '2026-10-01T00:00:00.000Z' }),
      ],
    ]);
    const items = readTrash(['x.m4a', 'x.deleted.json', 'z.deleted.json'], texts, NOW);
    expect(items.map((i) => [i.trashBase, i.folder, i.base])).toEqual([['x', 'Work', 'y']]);
    expect(expiredTrash(items, NOW)).toHaveLength(1);
    expect(expiredTrash(items, new Date('2026-10-20T00:00:00Z'))).toEqual([]);
  });
});
