import { describe, expect, it } from "vitest";
import { parseTsv } from "./tsv";

describe("parseTsv", () => {
  it("preserves empty single-column rows without counting the final line break", () => {
    expect(parseTsv("value\r\n\r\nx\r\n\r\n").rows).toEqual([[""], ["x"], [""]]);
  });
  it("parses a header row and tab-separated rows", () => {
    const t = parseTsv("name\tcnt\na\t1\nb\t2\n");
    expect(t.headers).toEqual(["name", "cnt"]);
    expect(t.rows).toEqual([["a", "1"], ["b", "2"]]);
  });
  it("returns an empty table for empty input", () => {
    expect(parseTsv("")).toEqual({ headers: [], rows: [] });
  });
  it("preserves blank rows, trailing fields and literal carriage returns", () => {
    expect(parseTsv("a\tb\r\n1\t\r\n\n\t2\n3\tend\r")).toEqual({
      headers: ["a", "b"], rows: [["1", ""], [""], ["", "2"], ["3", "end\r"]],
    });
  });
});
