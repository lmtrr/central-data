const EMPTY = 0;
const NUMBER = 1;
const TEXT = 2;
const NUMERIC = /^[+-]?(?:Infinity|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)$/;
const INTEGER = /^[+-]?\d+$/;
const TIME = /^((?:\d{4}-\d{2}-\d{2}[T ])?\d{2}:\d{2}:\d{2})(?:\.(\d+))?/;
const FRACTION_DIGITS = 12;
const collator = new Intl.Collator("en", { numeric: true, sensitivity: "accent" });

/** The order of names for a person: "2" comes before "10". */
export const compareNames = collator.compare;

export function sortByName<T>(items: T[], name: (item: T) => string): T[] {
  return items.toSorted((a, b) => compareNames(name(a), name(b)));
}

export interface SortKey { kind: number; value: number; text: string }

/** Makes the key of one cell. Make each key one time, before the sort. */
export function sortKey(raw: string): SortKey {
  if (raw === "") return { kind: EMPTY, value: 0, text: raw };
  const text = raw.trim();
  const value = NUMERIC.test(text) ? Number(text) : NaN;
  if (!Number.isNaN(value)) return { kind: NUMBER, value, text };
  return { kind: TEXT, value: 0, text: withFullFraction(raw) };
}

export const isNumber = (raw: string) => sortKey(raw).kind === NUMBER;

/** The collator reads the digits of a fraction as an integer, so all fractions must have the same length. */
function withFullFraction(text: string): string {
  const match = TIME.exec(text);
  if (!match) return text;
  const [found, time, fraction = ""] = match;
  return `${time}.${fraction.padEnd(FRACTION_DIGITS, "0")}${text.slice(found.length)}`;
}

/** Sorts empty text first, then numbers by value, then other text. */
export function compareSortKeys(a: SortKey, b: SortKey): number {
  if (a.kind !== b.kind) return a.kind - b.kind;
  if (a.kind === TEXT) return collator.compare(a.text, b.text);
  if (a.value !== b.value) return a.value < b.value ? -1 : 1;
  if (Math.abs(a.value) <= Number.MAX_SAFE_INTEGER) return 0;
  return compareLargeNumbers(a.text, b.text);
}

function compareLargeNumbers(a: string, b: string): number {
  const exactA = INTEGER.test(a);
  const exactB = INTEGER.test(b);
  // A tie between a rounded number and two different integers makes the order inconsistent.
  if (!exactA || !exactB) return Number(exactA) - Number(exactB);
  const left = BigInt(a);
  const right = BigInt(b);
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

export interface SortColumn<T> { key: (row: T) => SortKey; descending: boolean }

/** Sorts by the first column, then by the next columns for equal values. Rows with equal values keep their order. */
export function sortRows<T>(rows: T[], columns: SortColumn<T>[]): T[] {
  if (columns.length === 0) return rows;
  const keyed = rows.map((row) => ({ row, keys: columns.map(({ key }) => key(row)) }));
  keyed.sort((a, b) => {
    for (const [i, { descending }] of columns.entries()) {
      const compared = compareSortKeys(a.keys[i], b.keys[i]);
      if (compared) return descending ? -compared : compared;
    }
    return 0;
  });
  return keyed.map(({ row }) => row);
}
