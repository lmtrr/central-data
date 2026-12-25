import Decimal from "decimal.js";

const decimalLiteral = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const MAX_SUM_DIGITS = 1000;
const AVERAGE_DIGITS = 12;

/** The size of a selection, and the exact sum and the average of its numbers. */
export function selectionSummary(cells: string[][]) {
  const size = `${cells.length} × ${cells[0]?.length ?? 0}`;
  const numbers: Decimal[] = [];
  let highest = -Infinity;
  let lowest = Infinity;
  for (const row of cells) for (const value of row) {
    const text = value.trim();
    if (!decimalLiteral.test(text)) continue;
    const number = new Decimal(text);
    if (!number.isFinite() || Math.abs(number.e) > MAX_SUM_DIGITS) return `${size} · Value out of range`;
    numbers.push(number);
    highest = Math.max(highest, number.e);
    lowest = Math.min(lowest, number.e - number.precision() + 1);
  }
  if (!numbers.length) return size;
  // Allow for every decimal place and the carry from adding all selected values.
  const digits = highest - lowest + 1 + String(numbers.length).length;
  if (digits > MAX_SUM_DIGITS) return `${size} · Value out of range`;
  const Exact = Decimal.clone({ precision: Math.max(AVERAGE_DIGITS, digits) });
  const sum = numbers.reduce((total, n) => total.plus(n), new Exact(0));
  return `${size} · Numbers: ${numbers.length} · Sum: ${sum} · Average: ${sum.div(numbers.length).toSignificantDigits(AVERAGE_DIGITS)}`;
}
