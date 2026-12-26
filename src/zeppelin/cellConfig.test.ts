import { describe, expect, it } from "vitest";
import { columnWidth, isCollapsed, outputHeight, withOutputHeight } from "./cellConfig";

describe("isCollapsed", () => {
  it("needs both hides", () => {
    expect(isCollapsed({ editorHide: true, tableHide: true })).toBe(true);
    expect(isCollapsed({ editorHide: true })).toBe(false);
    expect(isCollapsed({})).toBe(false);
    expect(isCollapsed(undefined)).toBe(false);
  });
});

describe("columnWidth", () => {
  it.each([[6, 6], ["4", 4], [12.0, 12], ["3.0", 3]])("reads %j as %i columns", (colWidth, columns) => {
    expect(columnWidth({ colWidth })).toBe(columns);
  });

  it.each([undefined, null, "", "wide", 0, -2, 13, NaN])("gives a full width for %j", (colWidth) => {
    expect(columnWidth({ colWidth } as never)).toBe(12);
  });
});

describe("output height", () => {
  it("reads the object form and the array form", () => {
    expect(outputHeight({ results: { "1": { graph: { height: 420 } } } }, 1, "TABLE")).toBe(420);
    expect(outputHeight({ results: [{}, { graph: { height: "250.0" } }] }, 1, "TABLE")).toBe(250);
  });

  it.each([300, "300", undefined, null, "tall", 0, -5])("gives an automatic height for %j", (height) => {
    expect(outputHeight({ results: { "0": { graph: { height } } } } as never, 0, "TABLE")).toBeUndefined();
    expect(outputHeight({ results: { "0": { textHeight: height } } } as never, 0, "TEXT")).toBeUndefined();
  });

  it.each(["TEXT", "HTML", undefined])("reads only the text height for the type %s", (type) => {
    expect(outputHeight({ results: { "0": { graph: { height: 420 } } } }, 0, type)).toBeUndefined();
    expect(outputHeight({ results: [{ graph: { height: 420 }, textHeight: 250 }] }, 0, type)).toBe(250);
  });

  it.each(["TEXT", "HTML", undefined])("writes the text height and keeps the graph for the type %s", (type) => {
    const output = { graph: { mode: "table", height: 420 }, helium: { a: 1 } };
    expect(withOutputHeight({ results: { "0": output } }, 0, 500, type).results).toEqual({ "0": { ...output, textHeight: 500 } });
    expect(withOutputHeight({ results: [output] }, 1, 500, type).results).toEqual([output, { textHeight: 500 }]);
  });

  it("changes one output of the object form and keeps all other fields", () => {
    const config = {
      colWidth: 6, fontSize: 9,
      results: { "0": { graph: { mode: "table", height: 300 }, helium: { a: 1 } }, "1": { graph: { mode: "pieChart" } } },
    };
    expect(withOutputHeight(config, 0, 500, "TABLE")).toEqual({
      ...config,
      results: { ...config.results, "0": { graph: { mode: "table", height: 500 }, helium: { a: 1 } } },
    });
  });

  it("keeps the array form and fills the outputs before a new one", () => {
    const first = { graph: { mode: "table" }, helium: {} };
    expect(withOutputHeight({ results: [first] }, 2, 500, "TABLE").results).toEqual([first, {}, { graph: { height: 500 } }]);
  });

  it("starts from a config without results", () => {
    expect(withOutputHeight({ enabled: true }, 1, 90, "TABLE")).toEqual({ enabled: true, results: { "1": { graph: { height: 90 } } } });
  });
});
