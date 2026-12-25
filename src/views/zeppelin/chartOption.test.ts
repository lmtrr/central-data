import { expect, it } from "vitest";
import { chartOption, type ChartType } from "./chartOption";

const option = (type: ChartType, labels: string[], values: (number | null)[], groups?: string[]) =>
  chartOption({ type, name: "n", labels, values, groups }, "dark", (name) => name) as any;

it("shows the seven largest parts of a pie and one slice for the rest", () => {
  const values = [1, 9, null, 8, 7, 6, 5, 4, 3, 2, -5];
  const [series] = option("pie", values.map((value) => `v${value}`), values).series;
  expect(series.data.map((slice: { name: string }) => slice.name)).toEqual(["v9", "v8", "v7", "v6", "v5", "v4", "v3", "2 others"]);
  expect(series.data.at(-1).value).toBe(3);
  expect(new Set(series.data.map((slice: any) => slice.itemStyle.color)).size).toBe(8);
});

it("names the rest of a pie correctly when it has one part", () => {
  const values = [8, 7, 6, 5, 4, 3, 2, 1];
  const [series] = option("pie", values.map(String), values).series;
  expect(series.data.at(-1).name).toBe("1 other");
});

it("shortens the numbers of the axis only when they are large", () => {
  const label = (values: number[], tick: number) => option("bar", ["a"], values).yAxis.axisLabel.formatter(tick);
  expect(label([9000], 5000)).toBe((5000).toLocaleString());
  expect(label([98_000], 50_000)).toBe("50K");
});

it("rounds the top of the bars only when no bar goes down", () => {
  const radius = (values: number[]) => option("bar", ["a", "b"], values).series[0].itemStyle.borderRadius;
  expect(radius([1, 2])).toEqual([3, 3, 0, 0]);
  expect(radius([1, -2])).toBe(0);
});

it("splits the rows into one series for each group and adds up equal rows", () => {
  const { xAxis, series, legend } = option("bar", ["mon", "mon", "tue", "mon"], [1, 2, 3, 4], ["vn", "us", "vn", "vn"]);
  expect(xAxis.data).toEqual(["mon", "tue"]);
  expect(series.map((item: any) => [item.name, item.data, item.stack])).toEqual([["vn", [5, 3], "all"], ["us", [2, null], "all"]]);
  expect(legend).toBeDefined();
});

it("keeps the seven largest groups in their order and puts the others in one series", () => {
  const groups = ["a", "b", "c", "d", "e", "f", "g", "h", "i"];
  const { series } = option("line", groups.map(() => "x"), [9, 1, 8, 7, 2, 6, 5, 4, 3], groups);
  expect(series.map((item: any) => item.name)).toEqual(["a", "c", "d", "f", "g", "h", "i", "2 others"]);
  expect(series.at(-1).data).toEqual([3]);
});

it("removes the space between the parts when the bars are thin", () => {
  const labels = Array.from({ length: 300 }, (_, i) => `v${i}`);
  const values = labels.map((_, i) => i);
  const groups = labels.map((_, i) => `g${i % 2}`);
  expect(option("bar", ["a", "b"], [1, 2], ["x", "y"]).series[0].itemStyle.borderWidth).toBe(1);
  expect(option("bar", labels, values, groups).series[0].itemStyle.borderWidth).toBeUndefined();
});

it("shows the points of a dense line only where the line has no neighbor to connect", () => {
  const labels = Array.from({ length: 300 }, (_, i) => `v${i}`);
  const values = labels.map((_, i) => (i === 1 || i === 3 ? null : i));
  const { data } = option("line", labels, values).series[0];
  const shown = data.flatMap((point: any, i: number) => (point?.symbol === "none" ? [] : [i]));
  expect(shown).toEqual([0, 1, 2, 3]);
  expect(data[2]).toBe(2);
  expect(data[4]).toEqual({ value: 4, symbol: "none" });
  expect(option("line", ["a", "b"], [1, 2]).series[0].data).toEqual([1, 2]);
});

it.each(["bar", "line"] as const)("adds up the rows with the same label in a %s chart without a split", (type) => {
  const { xAxis, series, legend } = option(type, ["tue", "mon", "tue", "wed", "mon"], [1, 2, 3, null, null]);
  expect(xAxis.data).toEqual(["tue", "mon", "wed"]);
  expect(series.map((item: any) => [item.name, item.data, item.stack])).toEqual([["n", [4, 2, null], undefined]]);
  expect(legend).toBeUndefined();
});

it("keeps one empty series when a chart without a split has no rows", () => {
  expect(option("bar", [], []).series.map((item: any) => item.data)).toEqual([[]]);
});

it("adds up the rows with the same label before it selects the largest parts of a pie", () => {
  const [series] = option("pie", ["a", "b", "c", "d", "e", "f", "g", "h", "h", "a"], [1, 9, 8, 7, 6, 5, 4, 3, 3, -2]).series;
  expect(series.data.map((slice: any) => [slice.name, slice.value])).toEqual([["b", 9], ["c", 8], ["d", 7], ["e", 6], ["h", 6], ["f", 5], ["g", 4]]);
});

it("adds up decimal values without floating-point noise", () => {
  expect(option("bar", ["a", "a"], [0.1, 0.2]).series[0].data).toEqual([0.3]);
  const names = ["a", "b", "c", "d", "e", "f", "g", "h", "i"];
  const values = [9, 8, 7, 6, 5, 4, 3, 0.1, 0.2];
  expect(option("bar", names.map(() => "x"), values, names).series.at(-1).data).toEqual([0.3]);
  expect(option("pie", names, values).series[0].data.at(-1).value).toBe(0.3);
});
