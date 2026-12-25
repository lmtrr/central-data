import { createEffect, createSignal, onCleanup } from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import { themeName } from "../../../appearance";
import { reportError, reportSuccess } from "../../../status";
import { chartValue } from "../../../zeppelin/resultSample";
import { chartOption } from "../chartOption";
import { NO_SPLIT, type ChartChoice } from "./chartChoice";
import { cssToken } from "./cssToken";

const PNG_URL_PREFIX = "data:image/png;base64,";
const IMAGE_PIXEL_RATIO = 2;
const MAX_IMAGE_NAME_LENGTH = 100;
const CHART_TYPES = { Bar: "bar", Line: "line", Pie: "pie" } as const;

type Chart = import("echarts/core").ECharts;

function imageName(x: string, y: string): string {
  const name = `${y} by ${x}`.replace(/[/:\\\p{Cc}]/gu, "-");
  return `${[...name].slice(0, MAX_IMAGE_NAME_LENGTH).join("")}.png`;
}

/** The result is false when the user closes the file dialog. */
function saveChartImage(chart: Chart, name: string): Promise<boolean> {
  const url = chart.getDataURL({ type: "png", pixelRatio: IMAGE_PIXEL_RATIO, backgroundColor: cssToken("--content") });
  return invoke<boolean>("save_png", { name, data: url.slice(PNG_URL_PREFIX.length) });
}

interface Options {
  choice: ChartChoice;
  headers: () => string[];
  /** The rows that the chart draws. */
  rows: () => string[][];
  isReady: () => boolean;
}

/** Draws the chart in the element that gets `ref`. */
export function createChartDrawing({ choice, headers, rows, isReady }: Options) {
  const [drawn, setDrawn] = createSignal<Chart>();
  const [isSaving, setIsSaving] = createSignal(false);
  let host: HTMLDivElement | undefined;

  createEffect(() => {
    const mode = choice.mode();
    if (mode === "Table" || !isReady()) return;
    const theme = themeName();
    const split = choice.splitCol();
    const labels = rows().map((row) => row[choice.xCol()] ?? "");
    const values = rows().map((row) => chartValue(row[choice.yCol()]));
    const groups = mode === "Pie" || split === NO_SPLIT ? undefined : rows().map((row) => row[split] ?? "");
    const option = { type: CHART_TYPES[mode], name: headers()[choice.yCol()], labels, values, groups };
    let isCancelled = false;
    let chart: Chart | undefined;
    let observer: ResizeObserver | undefined;
    onCleanup(() => {
      isCancelled = true;
      observer?.disconnect();
      setDrawn(undefined);
      chart?.dispose();
    });
    void import("../charts").then(({ init }) => {
      if (isCancelled || !host) return;
      chart = init(host, undefined, { renderer: "canvas" });
      // An image from before the end of the first animation shows an incomplete chart.
      chart.on("finished", () => { setDrawn(chart); });
      chart.setOption(chartOption(option, theme, cssToken));
      if (typeof ResizeObserver === "undefined") return;
      // A hidden tab has no width. The chart keeps its size then.
      observer = new ResizeObserver(([entry]) => { if (entry.contentRect.width) chart?.resize(); });
      observer.observe(host);
    }).catch(reportError);
  });

  async function saveImage() {
    const chart = drawn();
    if (!chart || isSaving()) return;
    setIsSaving(true);
    try {
      const name = imageName(headers()[choice.xCol()], headers()[choice.yCol()]);
      if (await saveChartImage(chart, name)) reportSuccess("Saved the chart");
    } catch (error) {
      reportError(error);
    } finally {
      setIsSaving(false);
    }
  }

  return { ref: (element: HTMLDivElement) => { host = element; }, canSave: () => drawn() !== undefined && !isSaving(), saveImage };
}
