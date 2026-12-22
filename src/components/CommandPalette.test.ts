// @vitest-environment jsdom
import { expect, it } from "vitest";
import { rankItems } from "./CommandPalette";

const item = (label: string) => ({ label, hint: "Command" });

it("puts the start of a name before the start of a word, a part of a word and loose letters", () => {
  const items = ["Show past runs", "Unsparked", "Daily Spark", "Spark prod", "Refresh"].map(item);
  expect(rankItems(items, "spa").map((i) => i.label)).toEqual(["Spark prod", "Daily Spark", "Unsparked", "Show past runs"]);
});
