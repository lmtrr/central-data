import Decimal from "decimal.js";
import type { ThemeName } from "../../appearance";
import { counted } from "../../format";

export type ChartType = "bar" | "line" | "pie";
type Value = number | null;

export interface ChartData {
  type: ChartType;
  name: string;
  labels: string[];
  values: Value[];
  /** The series of each row. A pie has no groups. Rows with the same label and the same series are added up. */
  groups?: string[];
}

// The order of the hues keeps neighbors different also for a color-blind reader.
const CATEGORY_COLORS: Record<ThemeName, string[]> = {
  dark: ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef"],
  light: ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2"],
};
const COMPACT_FROM = 10_000;
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const LABEL_FONT_SIZE = 11.5;
const BAR_MAX_WIDTH = 24;
const BAR_RADIUS = 3;
// With more labels, the space between the parts of a bar hides the bar, and points hide the line.
const MAX_LABELS_WITH_DETAIL = 60;

/** The sum without the noise of binary numbers: 0.1 + 0.2 is 0.3. */
const add = (a: number, b: number) => new Decimal(a).plus(b).toNumber();

type Slice = { name: string; value: number };

/** The largest parts of the whole. A reader cannot compare more slices, so the rest is one slice. */
function pieSlices(labels: string[], values: Value[], limit: number): { slices: Slice[]; rest?: Slice } {
  const slices = labels.flatMap((name, i) => {
    const value = values[i];
    // A circle cannot show a part that is negative.
    return value !== null && value > 0 ? [{ name, value }] : [];
  }).sort((a, b) => b.value - a.value);
  if (slices.length <= limit) return { slices };
  const others = slices.slice(limit);
  return {
    slices: slices.slice(0, limit),
    rest: { name: counted(others.length, "other"), value: others.reduce((sum, slice) => add(sum, slice.value), 0) },
  };
}

interface Series { name: string; values: Value[]; isRest?: boolean }

/** The sums of one group by the position of their label. */
type Sums = Map<number, Value>;
interface Group { name: string; sums: Sums }

const magnitude = (sums: Sums) => [...sums.values()].reduce<number>((total, value) => add(total, Math.abs(value ?? 0)), 0);

function addValues(a: Value, b: Value): Value {
  if (a === null || b === null) return a ?? b;
  return add(a, b);
}

function addTo(sums: Sums, position: number, value: Value) {
  sums.set(position, addValues(sums.get(position) ?? null, value));
}

/** One series for each group in the order of the rows. The smallest groups above the limit are one series. */
function splitSeries(rows: { labels: string[]; values: Value[]; groups: string[] }, limit: number): { labels: string[]; series: Series[] } {
  const positions = new Map<string, number>();
  for (const label of rows.labels) if (!positions.has(label)) positions.set(label, positions.size);
  const labels = [...positions.keys()];
  const byGroup = new Map<string, Sums>();
  rows.groups.forEach((group, row) => {
    const sums: Sums = byGroup.get(group) ?? new Map();
    addTo(sums, positions.get(rows.labels[row])!, rows.values[row]);
    byGroup.set(group, sums);
  });
  // An array has a place for each label, so many groups with an array each need too much memory.
  const toValues = (sums: Sums) => labels.map((_, position) => sums.get(position) ?? null);
  const toSeries = ({ name, sums }: Group): Series => ({ name, values: toValues(sums) });
  const all = [...byGroup].map(([name, sums]) => ({ name, sums, size: magnitude(sums) }));
  if (all.length <= limit) return { labels, series: all.map(toSeries) };
  const largest = new Set(all.toSorted((a, b) => b.size - a.size).slice(0, limit));
  const others = all.filter((group) => !largest.has(group));
  const rest: Sums = new Map();
  for (const { sums } of others) for (const [position, value] of sums) addTo(rest, position, value);
  return {
    labels,
    series: [...all.filter((group) => largest.has(group)).map(toSeries), { name: counted(others.length, "other"), values: toValues(rest), isRest: true }],
  };
}

/** Without groups, all rows are in one series. */
function chartSeries(data: ChartData, limit: number): { labels: string[]; series: Series[] } {
  const { labels, series } = splitSeries({ ...data, groups: data.groups ?? data.labels.map(() => data.name) }, limit);
  return { labels, series: series.length > 0 || data.groups ? series : [{ name: data.name, values: [] }] };
}

/** A line cannot show a value between two missing values, so only that value keeps its point. */
function withoutLinePoints(values: Value[]) {
  const isMissing = (value: Value | undefined) => value === null || value === undefined;
  return values.map((value, i) =>
    isMissing(value) || (isMissing(values[i - 1]) && isMissing(values[i + 1])) ? value : { value, symbol: "none" });
}

function axisFormat(values: Value[]): (value: number) => string {
  const isLarge = values.some((value) => value !== null && Math.abs(value) >= COMPACT_FROM);
  return (value) => (isLarge ? compact.format(value) : value.toLocaleString());
}

export function chartOption(data: ChartData, theme: ThemeName, token: (name: string) => string) {
  const text = { color: token("--muted"), fontFamily: token("--ui-font"), fontSize: LABEL_FONT_SIZE };
  const line = { color: token("--border") };
  const base = {
    backgroundColor: "transparent",
    textStyle: { fontFamily: text.fontFamily },
    tooltip: {
      trigger: data.type === "pie" ? "item" : "axis",
      // The result can have any text, so the tooltip must not read it as HTML.
      renderMode: "richText",
      confine: true,
      backgroundColor: token("--raised"),
      borderColor: line.color,
      textStyle: { ...text, color: token("--text") },
      axisPointer: { type: data.type === "bar" ? "shadow" : "line", lineStyle: line },
    },
  };

  const colors = CATEGORY_COLORS[theme];
  const { labels, series } = chartSeries(data, colors.length);
  if (data.type === "pie") {
    const { slices, rest } = pieSlices(labels, series[0].values, colors.length);
    return {
      ...base,
      series: [{
        type: "pie", name: data.name, radius: "72%", label: text, labelLine: { lineStyle: line },
        itemStyle: { borderColor: token("--content"), borderWidth: 2 },
        data: [
          ...slices.map((slice, i) => ({ ...slice, itemStyle: { color: colors[i] } })),
          ...(rest ? [{ ...rest, itemStyle: { color: token("--faint") } }] : []),
        ],
      }],
    };
  }

  const isSplit = !!data.groups;
  const seriesColor = (item: Series, index: number) => {
    if (!isSplit) return token("--accent");
    return item.isRest ? token("--faint") : colors[index];
  };
  const isRounded = !isSplit && series[0].values.every((value) => value === null || value >= 0);
  const hasDetail = labels.length <= MAX_LABELS_WITH_DETAIL;
  // A line in the color of the page separates the parts of one bar.
  const partGap = isSplit && hasDetail ? { borderColor: token("--content"), borderWidth: 1 } : {};
  const pointSize = isSplit || !hasDetail ? 6 : 8;
  const points = (values: Value[]) => data.type === "bar" || hasDetail ? values : withoutLinePoints(values);
  const mark = data.type === "bar"
    ? { barMaxWidth: BAR_MAX_WIDTH, stack: isSplit ? "all" : undefined,
        itemStyle: { ...partGap, borderRadius: isRounded ? [BAR_RADIUS, BAR_RADIUS, 0, 0] : 0 } }
    : { symbol: "circle", showAllSymbol: true, symbolSize: pointSize, lineStyle: { width: 2 } };
  return {
    ...base,
    color: series.map(seriesColor),
    legend: isSplit ? { type: "scroll", top: 0, left: 0, icon: "roundRect", itemWidth: 10, itemHeight: 10, textStyle: text } : undefined,
    grid: { left: 4, right: 12, top: isSplit ? 36 : 16, bottom: 4, outerBoundsMode: "same", outerBoundsContain: "axisLabel" },
    xAxis: { type: "category", data: labels, axisLabel: text, axisLine: { lineStyle: line }, axisTick: { show: false } },
    yAxis: { type: "value", axisLabel: { ...text, formatter: axisFormat(series.flatMap((item) => item.values)) }, splitLine: { lineStyle: line } },
    series: series.map((item) => ({ type: data.type, name: item.name, data: points(item.values), ...mark })),
  };
}
