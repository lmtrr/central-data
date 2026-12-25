import { isNumber } from "../sortOrder";
import { parseTsv } from "./helpers";

const SAMPLE_LENGTH = 64 * 1024;
const NO_VALUE = /^\s*(?:null|nan)?\s*$/i;
/** A chart draws at most this number of rows. */
export const CHART_ROW_LIMIT = 5000;

/** A streaming output changes often, so only the start of the text gives the column types. */
export function sampleRows(data: string): string[][] {
  if (data.length <= SAMPLE_LENGTH) return parseTsv(data).rows;
  const sample = data.slice(0, SAMPLE_LENGTH);
  return parseTsv(sample.slice(0, sample.lastIndexOf("\n") + 1)).rows;
}

export function chartValue(cell: string | undefined): number | null {
  const text = cell?.trim();
  return text && Number.isFinite(Number(text)) ? Number(text) : null;
}

/** A large live result changes often, so this reads only the Y cells, up to the first number. */
export function hasChartValue(data: string, column: number): boolean {
  let start = data.indexOf("\n") + 1;
  for (let row = 0; row < CHART_ROW_LIMIT && start > 0 && start < data.length; row++) {
    const newline = data.indexOf("\n", start);
    const line = data.slice(start, newline < 0 ? data.length : newline);
    if (chartValue(line.split("\t", column + 1)[column]) !== null) return true;
    start = newline + 1;
  }
  return false;
}

/** A cell without a value does not change the type of a column, but a column needs a number. */
export function isNumeric(rows: string[][], column: number): boolean {
  const values = rows.map(row => row[column] ?? "").filter(text => !NO_VALUE.test(text));
  return values.length > 0 && values.every(isNumber);
}
