import { expect, it } from "vitest";
import { withoutColorCodes } from "./colorCodes";

it.each([
  ["a color", "\x1b[31mred\x1b[0m"],
  ["a color with colons", "\x1b[38:5:1mred\x1b[m"],
  ["the reset of tput", "\x1b[31mred\x1b(B\x1b[m"],
  ["a hidden cursor", "\x1b[?25lred\x1b[?25h"],
  ["a link that ends with a bell", "\x1b]8;;http://a.b/c\x07red\x1b]8;;\x07"],
  ["a link that ends with a string terminator", "\x1b]8;;http://a.b/c\x1b\\red\x1b]8;;\x1b\\"],
])("removes the terminal codes of %s", (_name, text) => expect(withoutColorCodes(text)).toBe("red"));

it("keeps the text after a link code that does not end", () => {
  expect(withoutColorCodes("\x1b]8;;http://a.b\nnext line")).toContain("next line");
});
