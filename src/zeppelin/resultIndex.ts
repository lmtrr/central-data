import type { SortingState } from "@tanstack/solid-table";
import { compareSortKeys, sortKey } from "../sortOrder";

export type IndexRequest = { revision: number; data?: string; query: string; column: number; sorting: SortingState };
export type IndexResponse = { revision: number; offsets: Uint32Array };

/** The start and the end of each line, one after the other. */
type LineOffsets = Uint32Array;

const FIELD_SEPARATOR = "\t";

function firstRow(data: string): number {
  const header = data.indexOf("\n");
  return header < 0 ? data.length : header + 1;
}

function countLines(data: string, start: number): number {
  let count = 0;
  for (let i = start; i < data.length;) {
    count++;
    const newline = data.indexOf("\n", i);
    if (newline < 0) break;
    i = newline + 1;
  }
  return count;
}

function allRows(data: string): LineOffsets {
  let start = firstRow(data);
  // Count first to allocate only the buffer that is transferred to the grid.
  const offsets = new Uint32Array(countLines(data, start) * 2);
  for (let i = 0; i < offsets.length; i += 2) {
    const newline = data.indexOf("\n", start);
    offsets[i] = start;
    offsets[i + 1] = newline < 0 ? data.length : newline - Number(data[newline - 1] === "\r");
    start = newline + 1;
  }
  return offsets;
}

// A split of the full line is slow when the output has many columns.
function fieldOf(line: string, column: number): string {
  let start = 0;
  for (let i = 0; i < column; i++) {
    const separator = line.indexOf(FIELD_SEPARATOR, start);
    if (separator < 0) return "";
    start = separator + 1;
  }
  const end = line.indexOf(FIELD_SEPARATOR, start);
  return end < 0 ? line.slice(start) : line.slice(start, end);
}

function filterRows(data: string, rows: LineOffsets, needle: string, column: number): LineOffsets {
  if (needle.includes(FIELD_SEPARATOR)) return new Uint32Array();
  const matches: number[] = [];
  for (let i = 0; i < rows.length; i += 2) {
    const line = data.slice(rows[i], rows[i + 1]);
    const text = column < 0 ? line : fieldOf(line, column);
    if (text.toLowerCase().includes(needle)) matches.push(rows[i], rows[i + 1]);
  }
  return new Uint32Array(matches);
}

function sortRows(data: string, rows: LineOffsets, sorting: SortingState): LineOffsets {
  const order = Array.from({ length: rows.length / 2 }, (_, i) => i);
  const lines = order.map((i) => data.slice(rows[i * 2], rows[i * 2 + 1]));
  const keys = sorting.map(({ id, desc }) => ({
    direction: desc ? -1 : 1,
    values: lines.map((line) => sortKey(fieldOf(line, columnIndex(id)))),
  }));
  order.sort((a, b) => {
    for (const { direction, values } of keys) {
      const diff = compareSortKeys(values[a], values[b]);
      if (diff) return diff * direction;
    }
    return 0;
  });
  const sorted = new Uint32Array(rows.length);
  order.forEach((i, n) => sorted.set(rows.subarray(i * 2, i * 2 + 2), n * 2));
  return sorted;
}

export function resultIndexer() {
  let data = "";
  let sorted: { key: string; offsets: LineOffsets } | undefined;
  return (request: IndexRequest): LineOffsets => {
    if (request.data !== undefined) {
      data = request.data;
      sorted = undefined;
    }
    const key = JSON.stringify(request.sorting);
    if (sorted?.key !== key) sorted = undefined;
    const needle = request.query.trim().toLowerCase();
    if (needle && sorted) return filterRows(data, sorted.offsets, needle, request.column);
    if (needle || !request.sorting.length) return indexResult(data, request);
    sorted ??= { key, offsets: indexResult(data, request) };
    // The worker transfers the returned buffer. Keep the full sort for filter resets.
    return sorted.offsets.slice();
  };
}

export function indexResult(data: string, { query, column, sorting }: IndexRequest): LineOffsets {
  const needle = query.trim().toLowerCase();
  const rows = needle ? filterRows(data, allRows(data), needle, column) : allRows(data);
  return sorting.length ? sortRows(data, rows, sorting) : rows;
}

/** The grid gives its columns the ids c0, c1 and so on. */
export const columnIndex = (id: string) => Number(id.slice(1));

export function indexedRows(data: string, offsets: LineOffsets) {
  const length = offsets.length / 2;
  return {
    length,
    slice(start = 0, end = length) {
      const rows: string[][] = [];
      for (let i = start; i < Math.min(length, end); i++) {
        rows.push(data.slice(offsets[2 * i], offsets[2 * i + 1]).split(FIELD_SEPARATOR));
      }
      return rows;
    },
  };
}
