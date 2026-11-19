/**
 * Search (PRD §16): a memo matches when every typed word is in its title or transcript, whatever the case and
 * accents.
 */

/** Text with case and accents taken out, for matching. */
export function foldText(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/** The words typed into the search box, folded; none when it's blank. */
export function searchWords(query: string): string[] {
  return foldText(query).split(/\s+/).filter(Boolean);
}

/** True when every word is somewhere in `texts`. No words match everything. */
export function matchesWords(words: readonly string[], ...texts: readonly string[]): boolean {
  if (words.length === 0) return true;
  const folded = foldText(texts.join('\n'));
  return words.every((w) => folded.includes(w));
}
