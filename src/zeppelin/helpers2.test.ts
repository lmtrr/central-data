import { describe, expect, it } from "vitest";
import { parseZeppelinDate, joinParagraphText, isCollapsed } from "./helpers";

describe("parseZeppelinDate", () => {
  it("parses the Zeppelin string form", () => {
    const ms = parseZeppelinDate("Dec 3, 2026, 2:32:21 PM");
    expect(ms).not.toBeNull();
    const d = new Date(ms!);
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(11);
    expect(d.getDate()).toBe(3);
    expect(d.getHours()).toBe(14);
    expect(d.getMinutes()).toBe(32);
    expect(d.getSeconds()).toBe(21);
  });
  it("handles AM and noon/midnight", () => {
    expect(new Date(parseZeppelinDate("Jan 1, 2026, 12:00:00 AM")!).getHours()).toBe(0);
    expect(new Date(parseZeppelinDate("Jan 1, 2026, 12:00:00 PM")!).getHours()).toBe(12);
  });
  it("returns null for junk", () => {
    expect(parseZeppelinDate("not a date")).toBeNull();
    expect(parseZeppelinDate(null)).toBeNull();
  });
});

describe("joinParagraphText", () => {
  it("joins with a single newline", () => {
    expect(joinParagraphText("a\n\n", "\nb")).toBe("a\nb");
    expect(joinParagraphText("a", "b")).toBe("a\nb");
  });
});

describe("isCollapsed", () => {
  it("needs both hides", () => {
    expect(isCollapsed({ editorHide: true, tableHide: true })).toBe(true);
    expect(isCollapsed({ editorHide: true })).toBe(false);
    expect(isCollapsed({})).toBe(false);
    expect(isCollapsed(undefined)).toBe(false);
  });
});
