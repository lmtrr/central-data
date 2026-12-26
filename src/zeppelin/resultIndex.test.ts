import { expect, it } from "vitest";
import { indexedRows, indexResult, resultIndexer } from "./resultIndex";
import { parseTsv } from "./tsv";

const data = "name\tcode\r\nA\t10\r\na\t2\r\nB\t\r\nA\t2";
const request = { revision: 1, query: "", column: -1, sorting: [] };

it("filters a transferred multi-column sort without changing ties or matching other columns", () => {
  const index = resultIndexer();
  const text = "group\tid\tname\r\nx\t2\tA\r\ny\t1\tX\r\nx\t10\tB\r\nx\t2\tC";
  const sorted = { ...request, sorting: [{ id: "c0", desc: false }, { id: "c1", desc: true }] };
  const initial = index({ ...sorted, data: text });
  structuredClone(initial, { transfer: [initial.buffer] });
  const query = (value: string, column: number) =>
    indexedRows(text, index({ ...sorted, query: value, column })).slice().map(row => row[2]);
  expect(query("X", 0)).toEqual(["B", "A", "C"]);
  expect(query("x", -1)).toEqual(["B", "A", "C", "X"]);
  expect(query("x\t2", -1)).toEqual([]);
  expect(query("X", 2)).toEqual(["X"]);
  expect(query("", 0)).toEqual(["B", "A", "C", "X"]);
});

it("restores sorted pages after a transfer and invalidates them on sort and source changes", () => {
  const index = resultIndexer();
  const sorted = { ...request, sorting: [{ id: "c0", desc: false }] };
  const text = "id\n10\n2";
  const initial = index({ ...sorted, data: text });
  structuredClone(initial, { transfer: [initial.buffer] });
  expect(indexedRows(text, index({ ...sorted, query: "10" })).slice()).toEqual([["10"]]);
  expect(indexedRows(text, index(sorted)).slice()).toEqual([["2"], ["10"]]);
  expect(indexedRows(text, index({ ...request, sorting: [{ id: "c0", desc: true }] })).slice()).toEqual([["10"], ["2"]]);
  expect(index({ ...sorted, data: "id\n1" })).toHaveLength(2);
});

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

it("sorts decimal, negative and exponent values by their number", () => {
  const values = ["1.5", "", "text", "-1", "1e3", "1.25", "-10", "2", "9007199254740993", "9007199254740992"];
  const text = `n\n${values.join("\n")}`;
  const rows = indexedRows(text, indexResult(text, { ...request, sorting: [{ id: "c0", desc: false }] })).slice();
  expect(rows.map(row => row[0])).toEqual(["", "-10", "-1", "1.25", "1.5", "2", "1e3", "9007199254740992", "9007199254740993", "text"]);
});

it("filters one column of a sorted result that was not sorted before", () => {
  const rows = indexedRows(data, resultIndexer()({ ...request, data, column: 1, query: "2", sorting: [{ id: "c0", desc: true }] })).slice();
  expect(rows).toEqual([["a", "2"], ["A", "2"]]);
});
