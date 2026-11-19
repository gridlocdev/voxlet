import { describe, expect, it } from 'vitest';
import { matchesWords, searchWords } from '../src/index.ts';

describe('search (PRD §16)', () => {
  it('needs every word, ignoring case and accents', () => {
    const words = searchWords('  cafe  IDEA ');
    expect(words).toEqual(['cafe', 'idea']);
    expect(matchesWords(words, 'Café idea for the kitchen')).toBe(true);
    expect(matchesWords(words, 'Café plans')).toBe(false);
    expect(matchesWords(searchWords('crème'), 'CREME brulee')).toBe(true);
  });

  it('matches across the title and transcript, and a blank search matches everything', () => {
    expect(matchesWords(searchWords('kitchen tiles'), 'Kitchen', 'we picked the tiles')).toBe(true);
    expect(matchesWords(searchWords('   '), 'anything')).toBe(true);
  });
});
