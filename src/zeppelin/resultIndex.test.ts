import { expect, it } from "vitest";
import { indexedRows, indexResult } from "./resultIndex";
import { parseTsv } from "./helpers";

const data = "name\tcode\r\nA\t10\r\na\t2\r\nB\t\r\nA\t2";
const request = { revision: 1, query: "", column: -1, sorting: [] };

it.each(["", "id", "id\n", "id\r\n01\r\n\r\n3", "a\tb\n1\t\n\n2\t3\n"])("indexes the same records as the small grid: %j", text => {
  expect(indexedRows(text, indexResult(text, request)).slice()).toEqual(parseTsv(text).rows);
});

it("pages through filtered rows in stable multi-column order", () => {
  const offsets = indexResult(data, { ...request, column: 0, query: "a",
    sorting: [{ id: "c0", desc: true }, { id: "c1", desc: false }] });
  const rows = indexedRows(data, offsets);
  expect(rows.length).toBe(3);
  expect(rows.slice(0, 2)).toEqual([["a", "2"], ["A", "2"]]);
  expect(rows.slice(2, 100)).toEqual([["A", "10"]]);
});

it("preserves empty values and does not match across columns", () => {
  expect(indexedRows(data, indexResult(data, request)).slice(2, 3)).toEqual([["B", ""]]);
  expect(indexResult(data, { ...request, query: "A\t10" })).toHaveLength(0);
});
