const EMPTY = 0;
const NUMBER = 1;
const TEXT = 2;
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const INTEGER = /^[+-]?\d+$/;
const collator = new Intl.Collator("en", { numeric: true, sensitivity: "accent" });

export interface SortKey { kind: number; value: number; text: string }

/** Makes the key of one cell. Make each key one time, before the sort. */
export function sortKey(raw: string): SortKey {
  if (raw === "") return { kind: EMPTY, value: 0, text: raw };
  const text = raw.trim();
  const value = DECIMAL.test(text) ? Number(text) : NaN;
  if (Number.isFinite(value)) return { kind: NUMBER, value, text };
  return { kind: TEXT, value: 0, text: raw };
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
