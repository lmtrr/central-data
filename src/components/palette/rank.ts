const NO_MATCH = Infinity;
const WORD_SEPARATOR = /[\s\-_./]/;

/** True when the text has all letters of the query in their order. */
function hasLooseLetters(text: string, query: string): boolean {
  let from = 0;
  for (const letter of query) {
    const at = text.indexOf(letter, from);
    if (at < 0) return false;
    from = at + letter.length;
  }
  return true;
}

/**
 * A lower rank is a better match: the start of the text, the start of a word, a part of a word, then separate words
 * or loose letters. A long hint has the loose letters of almost each short query, so they count only in the label.
 * The query must be in lower case. This runs for each item on each key press, so it does not split the text into words.
 */
function matchRank(item: { label: string; hint: string }, query: string, words: string[]): number {
  const t = `${item.label} ${item.hint}`.toLowerCase();
  let at = t.indexOf(query);
  if (at === 0) return 0;
  if (at < 0) return words.every((word) => t.includes(word)) || hasLooseLetters(item.label.toLowerCase(), query) ? 3 : NO_MATCH;
  if (WORD_SEPARATOR.test(query)) return 2;
  for (; at > 0; at = t.indexOf(query, at + 1)) if (WORD_SEPARATOR.test(t[at - 1])) return 1;
  return 2;
}

export function rankItems<T extends { label: string; hint: string }>(items: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  const words = q.split(/\s+/);
  const byRank: T[][] = [[], [], [], []];
  for (const item of items) byRank[matchRank(item, q, words)]?.push(item);
  return byRank.flat();
}
