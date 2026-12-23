import type { SortingState } from "@tanstack/solid-table";
import { compareSortKeys, sortKey, type SortKey } from "../sortOrder";

export type IndexRequest = { revision: number; data?: string; query: string; column: number; sorting: SortingState };
export type IndexResponse = { revision: number; offsets: Uint32Array };

function filterSorted(data: string, sorted: Uint32Array, needle: string, column: number) {
  if (needle.includes("\t")) return new Uint32Array();
  const matches: number[] = [];
  for (let i = 0; i < sorted.length; i += 2) {
    const line = data.slice(sorted[i], sorted[i + 1]);
    const value = column < 0 ? line : line.split("\t", column + 1)[column] ?? "";
    if (value.toLowerCase().includes(needle)) matches.push(sorted[i], sorted[i + 1]);
  }
  return new Uint32Array(matches);
}

export function resultIndexer() {
  let data = "";
  let sorted: { key: string; offsets: Uint32Array } | undefined;
  return (request: IndexRequest) => {
    if (request.data !== undefined) {
      data = request.data;
      sorted = undefined;
    }
    const key = JSON.stringify(request.sorting);
    if (sorted?.key !== key) sorted = undefined;
    const needle = request.query.trim().toLowerCase();
    if (needle && sorted) return filterSorted(data, sorted.offsets, needle, request.column);
    if (needle || !request.sorting.length) return indexResult(data, request);
    sorted ??= { key, offsets: indexResult(data, request) };
    // The worker transfers the returned buffer. Keep the full sort for filter resets.
    return sorted.offsets.slice();
  };
}

export function indexResult(data: string, { query, column, sorting }: IndexRequest) {
  const header = data.indexOf("\n");
  let start = header < 0 ? data.length : header + 1;
  const needle = query.trim().toLowerCase();
  if (!needle && !sorting.length) {
    // Count first to allocate only the buffer that is transferred to the grid.
    let count = 0;
    for (let i = start; i < data.length;) {
      count++;
      const end = data.indexOf("\n", i);
      if (end < 0) break;
      i = end + 1;
    }
    const index = new Uint32Array(count * 2);
    for (let i = 0; i < count; i++) {
      const newline = data.indexOf("\n", start);
      index[i * 2] = start;
      index[i * 2 + 1] = newline < 0 ? data.length : newline - Number(data[newline - 1] === "\r");
      start = newline + 1;
    }
    return index;
  }
  const offsets: number[] = [];
  const keys = sorting.map(s => ({ column: columnIndex(s.id), direction: s.desc ? -1 : 1, values: [] as SortKey[] }));
  while (start < data.length) {
    const newline = data.indexOf("\n", start);
    const end = newline < 0 ? data.length : newline - Number(data[newline - 1] === "\r");
    const line = needle || keys.length ? data.slice(start, end) : "";
    const cells = needle && column >= 0 ? line.split("\t") : undefined;
    if (!needle || (!needle.includes("\t") && (cells ? cells[column] ?? "" : line).toLowerCase().includes(needle))) {
      offsets.push(start, end);
      if (keys.length) {
        if (!cells && keys.length === 1 && keys[0].column === 0) {
          const tab = line.indexOf("\t");
          keys[0].values.push(sortKey(tab < 0 ? line : line.slice(0, tab)));
        } else {
          const fields = cells ?? line.split("\t");
          for (const key of keys) key.values.push(sortKey(fields[key.column] ?? ""));
        }
      }
    }
    if (newline < 0) break;
    start = newline + 1;
  }
  if (!keys.length) return new Uint32Array(offsets);
  const indices = keys[0].values.map((_, i) => i);
  indices.sort((a, b) => {
    for (const key of keys) {
      const diff = compareSortKeys(key.values[a], key.values[b]);
      if (diff) return diff * key.direction;
    }
    return 0;
  });
  const sorted = new Uint32Array(offsets.length);
  indices.forEach((i, n) => {
    sorted[n * 2] = offsets[i * 2];
    sorted[n * 2 + 1] = offsets[i * 2 + 1];
  });
  return sorted;
}

/** The grid gives its columns the ids c0, c1 and so on. */
export const columnIndex = (id: string) => Number(id.slice(1));

export function indexedRows(data: string, offsets: Uint32Array) {
  const length = offsets.length / 2;
  return {
    length,
    slice(start = 0, end = length) {
      const rows: string[][] = [];
      for (let i = start; i < Math.min(length, end); i++) {
        rows.push(data.slice(offsets[2 * i], offsets[2 * i + 1]).split("\t"));
      }
      return rows;
    },
  };
}
