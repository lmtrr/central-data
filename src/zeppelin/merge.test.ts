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

it("does not join two lines when one side removes the last line break and the other adds a line", () => {
  expect(mergeLines("x = 1\n", "x = 2", "x = 1\ny = 3")).toBe("x = 2\ny = 3");
  expect(mergeLines("x = 1\n", "x = 1\ny = 3", "x = 2")).toBe("x = 2\ny = 3");
});

it("adds no empty line when one side deletes a line and the other changes the next line", () => {
  expect(mergeLines("a\nb\n", "b\n", "a\nB\n")).toBe("B\n");
});
