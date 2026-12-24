const CHARACTER_WIDTH = 7;
const CELL_SPACE = 28;
const MIN_WIDTH = 80;
const MAX_WIDTH = 320;
const SORT_ARROW_LENGTH = 2;
const MAX_VALUES = 100;

/** The width in px of a column that shows the header and the first values. */
export function contentWidth(header: string, values: Iterable<unknown>): number {
  let longest = header.length + SORT_ARROW_LENGTH;
  let count = 0;
  for (const value of values) {
    if (count === MAX_VALUES) break;
    longest = Math.max(longest, String(value ?? "").length);
    count++;
  }
  return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, longest * CHARACTER_WIDTH + CELL_SPACE));
}

/** Reads a cell only when it is necessary, because a table can have many rows. */
export function* columnValues<Row>(rows: Iterable<Row>, cell: (row: Row) => unknown): Generator<unknown> {
  for (const row of rows) yield cell(row);
}
