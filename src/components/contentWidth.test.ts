import { expect, it } from "vitest";
import { contentWidth } from "./contentWidth";

const MIN = 80;
const MAX = 320;

it("gives the minimum to a short number", () => {
  expect(contentWidth("n", ["10", "42"])).toBe(MIN);
});

it("makes room for a long column name with its sort arrow", () => {
  expect(contentWidth("customer_country", ["DE"])).toBe((16 + 2) * 7 + 28);
});

it("uses the longest value", () => {
  expect(contentWidth("n", ["a", "x".repeat(20), "b"])).toBe(20 * 7 + 28);
});

it("limits a very long value to the maximum", () => {
  expect(contentWidth("n", ["x".repeat(100_000)])).toBe(MAX);
});

it("counts only the first 100 values", () => {
  const short = Array.from({ length: 99 }, () => "a");
  const long = "x".repeat(20);
  expect(contentWidth("n", [...short, long])).toBe(20 * 7 + 28);
  expect(contentWidth("n", [...short, "a", long])).toBe(MIN);
});

it("counts a missing value as empty text", () => {
  expect(contentWidth("", [null, undefined])).toBe(MIN);
});

it.each([
  ["Chinese", "数据工程师名字表"], ["Japanese", "ひらがなカタカナ"], ["Korean", "데이터엔지니어링"],
  ["Hangul Jamo", "\u1100".repeat(8)], ["full-width", "ＡＢＣ１２３！？"], ["emoji", "😀".repeat(8)],
])("counts a wide character as two: %s", (_, text) => {
  expect(contentWidth("n", [text])).toBe(16 * 7 + 28);
});
