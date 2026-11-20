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

/**
 * Where the words are in `text`, as [start, end) ranges into it, merged and in order, for the transcript's
 * highlights (§16). Folding can change a character's length, so each match is mapped back to `text`'s own indexes.
 */
export function wordRanges(words: readonly string[], text: string): [number, number][] {
  if (words.length === 0) return [];
  // The folded text, and for each of its code units the index in `text` it came from.
  let folded = '';
  const from: number[] = [];
  for (let i = 0; i < text.length;) {
    const ch = String.fromCodePoint(text.codePointAt(i)!);
    const f = foldText(ch);
    folded += f;
    for (let k = 0; k < f.length; k++) from.push(i);
    i += ch.length;
  }
  from.push(text.length);
  const ranges: [number, number][] = [];
  for (const word of words)
    for (let at = folded.indexOf(word); at !== -1; at = folded.indexOf(word, at + word.length)) {
      const end = at + word.length;
      // The end is just past the last matched character in `text`.
      const last = from[end - 1]!;
      let stop = last + String.fromCodePoint(text.codePointAt(last)!).length;
      // Marks that fold away (a decomposed accent) belong to the letter before them.
      while (stop < text.length && foldText(String.fromCodePoint(text.codePointAt(stop)!)) === '')
        stop += String.fromCodePoint(text.codePointAt(stop)!).length;
      ranges.push([from[at]!, stop]);
    }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const r of ranges) {
    const prev = merged.at(-1);
    if (prev && r[0] <= prev[1]) prev[1] = Math.max(prev[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  return merged;
}
