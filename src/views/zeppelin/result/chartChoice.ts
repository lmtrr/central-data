import { batch, createComputed, createEffect, createMemo, createSignal, on } from "solid-js";
import { hasChartValue } from "../../../zeppelin/resultSample";
import { savedChart, type AxisColumn, type ChartColumn, type ChosenChart } from "../../../zeppelin/savedChart";
import type { ZeppelinParagraphConfig } from "../../../zeppelin/types";

export const CHART_MODES = ["Table", "Bar", "Line", "Pie"] as const;
type ChartMode = (typeof CHART_MODES)[number];
interface Choice { mode: ChartMode; x?: AxisColumn; y?: AxisColumn; split?: ChartColumn }

export const NO_SPLIT = -1;

// Each run makes a new grid. The chart of the cell must stay as the user set it.
const choices = new Map<string, Choice>();

interface Options {
  tableKey: string;
  config: () => ZeppelinParagraphConfig | null | undefined;
  outputIndex: number;
  data: () => string;
  headers: () => string[];
  numericColumns: () => boolean[];
  /** Saves the choice of the user in the note. */
  onChoose: (chart: ChosenChart) => void;
}

export type ChartChoice = ReturnType<typeof createChartChoice>;

/** The view of a table result and the columns of its chart. */
export function createChartChoice({ tableKey, config, outputIndex, data, headers, numericColumns, onChoose }: Options) {
  const [stored, setStored] = createSignal(choices.get(tableKey));
  const [chosenMode, setMode] = createSignal(stored()?.mode);
  const [chosenX, setX] = createSignal(stored()?.x);
  const [chosenY, setY] = createSignal(stored()?.y);
  const [chosenSplit, setSplit] = createSignal<ChartColumn | typeof NO_SPLIT | undefined>(stored()?.split);
  const saved = createMemo(() => (stored() ? undefined : savedChart(config(), outputIndex, headers())));

  // New rows must not move the columns that the chart shows, also when the app selected them.
  createComputed(on(data, () => batch(() => {
    const shown = choices.get(tableKey);
    if (!shown) return;
    setStored(shown);
    setMode(shown.mode);
    setX(shown.x);
    setY(shown.y);
    setSplit(shown.split);
  }), { defer: true }));

  const column = (index: number): ChartColumn => ({ index, header: headers()[index] });
  const kept = <T extends ChartColumn>(old: T | undefined) => (old && headers()[old.index] === old.header ? old : undefined);
  // A running cell can send its headers after the grid opens, so the columns are not compared only one time.
  const xAxis = () => kept(chosenX()) ?? saved()?.x;
  const yAxis = () => kept(chosenY()) ?? saved()?.y;

  function defaultX(): number {
    const numeric = numericColumns();
    const isOnlyFirstNumeric = numeric.indexOf(true) === 0 && numeric.lastIndexOf(true) === 0;
    return numeric.length > 1 && isOnlyFirstNumeric ? 1 : 0;
  }
  const xCol = createMemo(() => xAxis()?.index ?? defaultX());
  const firstValues = () => numericColumns().findIndex((numeric, i) => numeric && i !== xCol());
  const hasValues = () => firstValues() >= 0;
  const defaultY = () => (hasValues() ? firstValues() : Math.min(1, headers().length - 1));
  const yCol = createMemo(() => {
    const axis = yAxis();
    return axis && (axis.chosen || axis.index !== xCol()) ? axis.index : defaultY();
  });
  const splitCol = createMemo(() => {
    const chosen = chosenSplit();
    if (chosen === NO_SPLIT) return NO_SPLIT;
    return (kept(chosen) ?? saved()?.split)?.index ?? NO_SPLIT;
  });

  const hasChoice = () =>
    stored() !== undefined || [chosenMode(), chosenX(), chosenY(), chosenSplit()].some((value) => value !== undefined);
  // The memos of the chart keep it as it is when another field of the config changes, for example the height.
  const mode = createMemo<ChartMode>(() => {
    const chosen = chosenMode();
    if (chosen) return chosen;
    const chart = saved();
    // Without a number the chart is empty. A user who selects a column wants to see the chart.
    return chart && (hasChoice() || hasChartValue(data(), yCol())) ? chart.mode : "Table";
  });

  function storedAxis(axis: AxisColumn | undefined, index: number): AxisColumn | undefined {
    if (axis?.chosen) return { ...column(index), chosen: true };
    if (mode() === "Table" || (!axis && !hasValues())) return undefined;
    return { ...column(index), chosen: false };
  }
  const split = () => (splitCol() === NO_SPLIT ? undefined : column(splitCol()));

  createEffect(() => {
    // A running cell makes a grid before its headers arrive. That grid must not hide the chart of the note or remove the chosen columns.
    if (!hasChoice() || headers().length === 0) return;
    choices.set(tableKey, { mode: mode(), x: storedAxis(xAxis(), xCol()), y: storedAxis(yAxis(), yCol()), split: split() });
  });

  function choose(change: () => void) {
    change();
    onChoose({ mode: mode(), x: column(xCol()), y: column(yCol()), split: split() });
  }

  return {
    mode, xCol, yCol, splitCol,
    chooseMode: (next: ChartMode) => choose(() => setMode(next)),
    chooseX: (index: number) => choose(() => setX({ ...column(index), chosen: true })),
    chooseY: (index: number) => choose(() => setY({ ...column(index), chosen: true })),
    chooseSplit: (index: number) => choose(() => setSplit(index === NO_SPLIT ? NO_SPLIT : column(index))),
  };
}
