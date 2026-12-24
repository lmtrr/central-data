const CHARACTER_WIDTH = 7;
const CELL_SPACE = 28;
const MIN_WIDTH = 80;
const MAX_WIDTH = 320;
const SORT_ARROW_LENGTH = 2;
const MAX_VALUES = 100;
const MAX_CHARACTERS = Math.ceil(MAX_WIDTH / CHARACTER_WIDTH);
// Hangul Jamo, CJK, Hiragana, Katakana, Hangul syllables and full-width forms.
// An emoji or a rare CJK character is a surrogate pair, so its length is two already.
const WIDE_CHARACTERS = /[\u1100-\u115F\u2E80-\u303E\u3041-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE6F\uFF01-\uFF60\uFFE0-\uFFE6]/g;

/** The number of narrow characters with the same width. It reads only the part that a column can show. */
function textLength(text: string): number {
  const shown = text.slice(0, MAX_CHARACTERS);
  return shown.length + (shown.match(WIDE_CHARACTERS)?.length ?? 0);
}

/** The width in px of a column that shows the header and the first values. */
export function contentWidth(header: string, values: Iterable<unknown>): number {
  let longest = textLength(header) + SORT_ARROW_LENGTH;
  let count = 0;
  for (const value of values) {
    if (count === MAX_VALUES) break;
    longest = Math.max(longest, textLength(String(value ?? "")));
    count++;
  }
  return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, longest * CHARACTER_WIDTH + CELL_SPACE));
}

/** Reads a cell only when it is necessary, because a table can have many rows. */
export function* columnValues<Row>(rows: Iterable<Row>, cell: (row: Row) => unknown): Generator<unknown> {
  for (const row of rows) yield cell(row);
}
