import { expect, it } from "vitest";
import { mergeLines } from "./merge";

it("combines independent line edits and preserves line endings", () => {
  expect(mergeLines("a\r\nb\r\nc", "A\r\nb\r\nc", "a\r\nb\r\nC")).toBe("A\r\nb\r\nC");
});

it("rejects overlapping replacements and insertions at the same point", () => {
  expect(mergeLines("a\nb", "A\nb", "B\nb")).toBeUndefined();
  expect(mergeLines("a\nb", "a\nX\nb", "a\nY\nb")).toBeUndefined();
});
