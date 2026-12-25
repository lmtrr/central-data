import { describe, expect, it } from "vitest";
import { savedChart, withSavedChart } from "./savedChart";

const HEADERS = ["age", "value", "marital"];
const age = { name: "age", index: 0.0, aggr: "sum" };
const value = { name: "value", index: 1.0, aggr: "sum" };
const marital = { name: "marital", index: 2.0, aggr: "sum" };
const bar = { mode: "multiBarChart", height: 300, keys: [age], values: [value], groups: [marital] };
const chartOf = (graph: unknown, headers = HEADERS) => savedChart({ results: { "0": { graph } } } as never, 0, headers);

describe("savedChart", () => {
  it("reads the mode and the columns of the output from an object or an array", () => {
    const chart = {
      mode: "Bar", x: { index: 0, header: "age", chosen: true }, y: { index: 1, header: "value", chosen: true },
      split: { index: 2, header: "marital" },
    };
    expect(savedChart({ results: { "1": { graph: bar } } }, 1, HEADERS)).toEqual(chart);
    expect(savedChart({ results: [{}, { graph: bar }] }, 1, HEADERS)).toEqual(chart);
    expect(savedChart({ results: [{}, { graph: bar }] }, 0, HEADERS)).toBeUndefined();
  });

  it.each([
    ["multiBarChart", "Bar"], ["lineChart", "Line"], ["stackedAreaChart", "Line"], ["pieChart", "Pie"],
    ["table", undefined], ["scatterChart", undefined], ["constructor", undefined], [undefined, undefined], [3, undefined],
  ])("reads the mode %s as %s", (mode, expected) => {
    expect(chartOf({ ...bar, mode, groups: [] })?.mode).toBe(expected);
  });

  it.each([[{}], [{ keys: [], values: [], groups: [] }], [{ keys: null, values: null }]])("gives only the mode for the columns %j", (columns) => {
    expect(chartOf({ mode: "lineChart", ...columns })).toEqual({ mode: "Line" });
  });

  it("gives no chart while the output has no headers", () => {
    expect(chartOf({ mode: "lineChart" }, [])).toBeUndefined();
    expect(chartOf(bar, ["age"])).toBeUndefined();
  });

  it.each([
    ["no key", { keys: [] }],
    ["no value", { values: [] }],
    ["two keys", { keys: [age, marital] }],
    ["two values", { values: [value, age] }],
    ["two groups", { groups: [marital, age] }],
    ["a pie with a group", { mode: "pieChart" }],
    ["another column name", { keys: [{ ...age, name: "job" }] }],
    ["another column index", { groups: [{ ...marital, index: 1 }] }],
    ["a column index after the headers", { values: [{ ...value, index: 7 }] }],
    ["another aggregation", { values: [{ ...value, aggr: "avg" }] }],
  ])("gives no chart for %s", (_, change) => {
    expect(chartOf({ ...bar, ...change })).toBeUndefined();
  });

  it("accepts a value without an aggregation", () => {
    expect(chartOf({ ...bar, values: [{ name: "value", index: 1 }] })?.y?.index).toBe(1);
  });

  it.each([
    [undefined], [null], ["text"], [{ results: null }], [{ results: "text" }], [{ results: [null] }], [{ results: [{ graph: null }] }],
    [{ results: [{ graph: "text" }] }], [{ results: [{ graph: { ...bar, keys: "a" } }] }], [{ results: [{ graph: { ...bar, keys: [null] } }] }],
    [{ results: [{ graph: { ...bar, values: [5] } }] }], [{ results: [{ graph: { ...bar, groups: {} } }] }],
    [{ results: [{ graph: { ...bar, keys: [{ name: "age", index: "0" }] } }] }],
  ])("gives no chart for the invalid config %j", (config) => {
    expect(savedChart(config as never, 0, HEADERS)).toBeUndefined();
  });
});

describe("withSavedChart", () => {
  const x = { index: 0, header: "age" };
  const y = { index: 1, header: "value" };

  it("writes a chart that opens in the same way", () => {
    const config = withSavedChart({ colWidth: 6 }, 1, { mode: "Bar", x, y, split: { index: 2, header: HEADERS[2] } });
    expect(config.colWidth).toBe(6);
    expect(savedChart(config, 1, HEADERS)).toEqual({
      mode: "Bar", x: { ...x, chosen: true }, y: { ...y, chosen: true }, split: { index: 2, header: HEADERS[2] },
    });
  });

  it("keeps the other settings of the output, and an area chart that the app shows as a line", () => {
    const config = { results: [{ graph: { mode: "stackedAreaChart", height: 500 } }] };
    expect(withSavedChart(config, 0, { mode: "Line", x, y })).toMatchObject({ results: [{ graph: { mode: "stackedAreaChart", height: 500 } }] });
    expect(withSavedChart(config, 0, { mode: "Table", x, y })).toMatchObject({ results: [{ graph: { mode: "table", height: 500 } }] });
  });
});
