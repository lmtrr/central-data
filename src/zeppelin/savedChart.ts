import { withOutputConfig } from "./cellConfig";
import type { ZeppelinOutputConfig, ZeppelinParagraphConfig } from "./types";

export interface ChartColumn { index: number; header: string }
export interface AxisColumn extends ChartColumn { chosen: boolean }

export interface SavedChart {
  mode: "Bar" | "Line" | "Pie";
  x?: AxisColumn;
  y?: AxisColumn;
  split?: ChartColumn;
}

const MODES = new Map<unknown, SavedChart["mode"]>([
  ["multiBarChart", "Bar"], ["lineChart", "Line"], ["stackedAreaChart", "Line"], ["pieChart", "Pie"],
]);
// The app adds up the rows with the same X value. It has no other aggregation.
const AGGREGATION = "sum";

type SavedColumn = { name?: unknown; index?: unknown; aggr?: unknown } | null | undefined;

function columnOf(saved: SavedColumn, headers: string[]): ChartColumn | undefined {
  if (typeof saved?.index !== "number" || typeof saved.name !== "string") return undefined;
  return headers[saved.index] === saved.name ? { index: saved.index, header: saved.name } : undefined;
}

/** The chart that the note has saved for a table output. Undefined means a table, also when the app cannot draw the chart. */
export function savedChart(
  config: ZeppelinParagraphConfig | null | undefined, index: number, headers: string[],
): SavedChart | undefined {
  const outputs = config?.results as Record<number, ZeppelinOutputConfig | null> | null | undefined;
  const graph = outputs?.[index]?.graph;
  const mode = MODES.get(graph?.mode);
  if (!mode || headers.length === 0) return undefined;

  const keys = graph?.keys ?? [];
  const values = graph?.values ?? [];
  const groups = graph?.groups ?? [];
  if (!Array.isArray(keys) || !Array.isArray(values) || !Array.isArray(groups)) return undefined;
  if (keys.length === 0 && values.length === 0) return { mode };
  if (keys.length !== 1 || values.length !== 1 || groups.length > (mode === "Pie" ? 0 : 1)) return undefined;

  const x = columnOf(keys[0] as SavedColumn, headers);
  const y = columnOf(values[0] as SavedColumn, headers);
  const split = columnOf(groups[0] as SavedColumn, headers);
  const aggregation = (values[0] as SavedColumn)?.aggr ?? AGGREGATION;
  if (!x || !y || (groups.length > 0 && !split) || aggregation !== AGGREGATION) return undefined;
  return { mode, x: { ...x, chosen: true }, y: { ...y, chosen: true }, ...(split && { split }) };
}

/** The choice of the user in an output. */
export interface ChosenChart { mode: SavedChart["mode"] | "Table"; x: ChartColumn; y: ChartColumn; split?: ChartColumn }

const ZEPPELIN_MODES: Record<ChosenChart["mode"], string> = {
  Table: "table", Bar: "multiBarChart", Line: "lineChart", Pie: "pieChart",
};

export function withSavedChart(config: ZeppelinParagraphConfig, index: number, chart: ChosenChart): ZeppelinParagraphConfig {
  const column = ({ index: position, header }: ChartColumn) => ({ name: header, index: position, aggr: AGGREGATION });
  return withOutputConfig(config, index, output => {
    const graph = output?.graph;
    if (chart.mode === "Table") return { ...output, graph: { ...graph, mode: ZEPPELIN_MODES.Table } };
    // Two modes of Zeppelin are the same chart in the app.
    const mode = MODES.get(graph?.mode) === chart.mode ? graph?.mode : ZEPPELIN_MODES[chart.mode];
    const groups = chart.split && chart.mode !== "Pie" ? [column(chart.split)] : [];
    return { ...output, graph: { ...graph, mode, keys: [column(chart.x)], values: [column(chart.y)], groups } };
  });
}
