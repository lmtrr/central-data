import { expect, it } from "vitest";
import { mergeLines } from "./merge";

it("combines independent line edits and preserves line endings", () => {
  expect(mergeLines("a\r\nb\r\nc", "A\r\nb\r\nc", "a\r\nb\r\nC")).toBe("A\r\nb\r\nC");
});

it("rejects overlapping replacements and insertions at the same point", () => {
  expect(mergeLines("a\nb", "A\nb", "B\nb")).toBeUndefined();
  expect(mergeLines("a\nb", "a\nX\nb", "a\nY\nb")).toBeUndefined();
});

it("rejects an insertion in lines that the other side deleted", () => {
  expect(mergeLines("a\nb\nc\nd", "a\nd", "a\nb\nX\nc\nd")).toBeUndefined();
});

it("takes a change that both sides made one time and keeps the other changes", () => {
  expect(mergeLines("a\nb\nc\nd\ne", "A\nb\nC\nd\ne", "A\nb\nc\nd\nE")).toBe("A\nb\nC\nd\nE");
  expect(mergeLines("a\nb", "A\nb", "A\nb")).toBe("A\nb");
});

it("takes the side that changed when the other side is equal to the base", () => {
  expect(mergeLines("a\nb", "a\nb", "a\nB")).toBe("a\nB");
  expect(mergeLines("a\nb", "a\nB", "a\nb")).toBe("a\nB");
});
