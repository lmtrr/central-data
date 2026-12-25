import { lastState } from "../../colorCodes";
import { counted } from "../../format";
import { createEffect, createMemo, createSignal, For, Index, on, onCleanup, Show, type JSX } from "solid-js";
import { AnsiUp } from "ansi_up";
import Decimal from "decimal.js";
import type { SortingState } from "@tanstack/solid-table";
import { columnIndex, indexedRows, type IndexRequest, type IndexResponse } from "../../zeppelin/resultIndex";
import { invoke } from "@tauri-apps/api/core";
import { openLink } from "../../links";
import { state } from "../../store";
import { isNumber, sortKey, sortRows } from "../../sortOrder";
import { copyText } from "../../contextmenu";
import { reportError, reportSuccess } from "../../status";
import { EXPORT_BATCH_SIZE, exportCsv } from "../../csv";
import { failureDetails, failureLine, historyLinks } from "../../zeppelin/failure";
import FilterInput from "../../components/FilterInput";
import { columnValues, contentWidth } from "../../components/contentWidth";
import DataTable, { type Col, type RowSource } from "../../components/DataTable";
import { DEFAULT_OUTPUT_HEIGHT, outputHeight, parseTsv } from "../../zeppelin/helpers";
import { savedChart, type AxisColumn, type ChartColumn, type ChosenChart } from "../../zeppelin/savedChart";
import ResizeHandle from "./ResizeHandle";
import { chartOption } from "./chartOption";
import { formats, selectionExport, type Format } from "../../zeppelin/selectionExport";
import type { ZeppelinMsg, ZeppelinParagraphConfig, ZeppelinResults } from "../../zeppelin/types";
import { themeName, type ThemeName } from "../../appearance";

const ANSI_NAMES = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];
// The terminal colors of a result: the normal row and the bright row, for each theme.
const ANSI_THEMES: Record<ThemeName, string[][]> = {
  dark: [
    ["#6B6B72", "#F85149", "#3FB950", "#D29922", "#6CA0FF", "#D2A8FF", "#56D4DD", "#E8E8EA"],
    ["#9A9AA0", "#FFA198", "#7EE787", "#F2CC60", "#79C0FF", "#E6A5FF", "#76E3EA", "#FFFFFF"],
  ],
  light: [
    ["#6E7781", "#CF222E", "#1A7F37", "#9A6700", "#0969DA", "#8250DF", "#1B7C83", "#24292F"],
    ["#57606A", "#A40E26", "#116329", "#7D4E00", "#218BFF", "#A475F9", "#3192AA", "#1D1D1F"],
  ],
};

function hexToRgb(hex: string): [number, number, number] {
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

type AnsiColor = { rgb: [number, number, number]; class_name: string };

// A converter keeps an open color and a partial escape, so each conversion needs its own.
function ansiFor(theme: ThemeName): AnsiUp {
  const converter = new AnsiUp();
  const themed = converter as unknown as {
    ansi_colors: AnsiColor[][];
    palette_256: AnsiColor[];
  };
  themed.ansi_colors = ANSI_THEMES[theme].map((row, i) =>
    row.map((hex, j) => ({
      rgb: hexToRgb(hex),
      class_name: `ansi-${i === 0 ? ANSI_NAMES[j] : `bright-${ANSI_NAMES[j]}`}`,
    })),
  );
  const named = themed.ansi_colors.flat();
  themed.palette_256.splice(0, named.length, ...named);
  return converter;
}

const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const CHART_MODES = ["Table", "Bar", "Line", "Pie"] as const;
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
  const url = chart.getDataURL({ type: "png", pixelRatio: IMAGE_PIXEL_RATIO, backgroundColor: token("--content") });
  return invoke<boolean>("save_png", { name, data: url.slice(PNG_URL_PREFIX.length) });
}

interface Props {
  results: ZeppelinResults | null | undefined;
  source?: string;
  select?: (from: number, to: number, source: string) => void;
  noteKey: string;
  paragraphId: string;
  config?: ZeppelinParagraphConfig | null;
  setHeight?: (index: number, height: number, type: ZeppelinMsg["type"]) => void;
  setChart?: (index: number, chart: ChosenChart) => void;
}

type ChartMode = (typeof CHART_MODES)[number];
interface ChartChoice { mode: ChartMode; x?: AxisColumn; y?: AxisColumn; split?: ChartColumn }
// Each run makes a new grid. The chart of the cell must stay as the user set it.
const chartChoices = new Map<string, ChartChoice>();

const PAGE_SIZE = 100;
const WORKER_THRESHOLD = 1_000_000;
const CHART_ROW_LIMIT = 5000;
type Row = string[];
const NO_SPLIT = -1;
const SAMPLE_LENGTH = 64 * 1024;

/** A streaming output changes often, so only the start of the text gives the column types. */
function sampleRows(data: string): Row[] {
  if (data.length <= SAMPLE_LENGTH) return parseTsv(data).rows;
  const sample = data.slice(0, SAMPLE_LENGTH);
  return parseTsv(sample.slice(0, sample.lastIndexOf("\n") + 1)).rows;
}

function chartValue(cell: string | undefined): number | null {
  const text = cell?.trim();
  return text && Number.isFinite(Number(text)) ? Number(text) : null;
}

/** A large live result changes often, so this reads only the Y cells, up to the first number. */
function hasChartValue(data: string, column: number): boolean {
  let start = data.indexOf("\n") + 1;
  for (let row = 0; row < CHART_ROW_LIMIT && start > 0 && start < data.length; row++) {
    const newline = data.indexOf("\n", start);
    const line = data.slice(start, newline < 0 ? data.length : newline);
    if (chartValue(line.split("\t", column + 1)[column]) !== null) return true;
    start = newline + 1;
  }
  return false;
}

const NO_VALUE = /^\s*(?:null|nan)?\s*$/i;

/** A cell without a value does not change the type of a column, but a column needs a number. */
function isNumeric(rows: Row[], column: number): boolean {
  const values = rows.map(row => row[column] ?? "").filter(text => !NO_VALUE.test(text));
  return values.length > 0 && values.every(isNumber);
}

function SelectionExport(props: { headers: string[]; rows: Row[] }) {
  async function copy(format: Format) {
    try {
      await copyText(selectionExport(format, props.headers, props.rows));
      reportSuccess(format === "Spark SQL INSERT" ? "Copied INSERT. Replace target_table before use." : `Copied ${format}`);
    } catch (error) { reportError(error); }
  }
  return <select aria-label="Copy selection as" onChange={event => {
    const format = event.currentTarget.value as Format;
    event.currentTarget.value = "";
    if (format) void copy(format);
  }}>
    <option value="" disabled selected>Copy as…</option>
    <For each={formats}>{format => <option>{format}</option>}</For>
  </select>;
}

const decimalLiteral = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const MAX_SUM_DIGITS = 1000;
const AVERAGE_DIGITS = 12;
function selectionSummary(cells: string[][]) {
  const size = `${cells.length} × ${cells[0]?.length ?? 0}`;
  const numbers: Decimal[] = [];
  let highest = -Infinity;
  let lowest = Infinity;
  for (const row of cells) for (const value of row) {
    const text = value.trim();
    if (!decimalLiteral.test(text)) continue;
    const number = new Decimal(text);
    if (!number.isFinite() || Math.abs(number.e) > MAX_SUM_DIGITS) return `${size} · Value out of range`;
    numbers.push(number);
    highest = Math.max(highest, number.e);
    lowest = Math.min(lowest, number.e - number.precision() + 1);
  }
  if (!numbers.length) return size;
  // Allow for every decimal place and the carry from adding all selected values.
  const digits = highest - lowest + 1 + String(numbers.length).length;
  if (digits > MAX_SUM_DIGITS) return `${size} · Value out of range`;
  const Exact = Decimal.clone({ precision: Math.max(AVERAGE_DIGITS, digits) });
  const sum = numbers.reduce((total, n) => total.plus(n), new Exact(0));
  return `${size} · Numbers: ${numbers.length} · Sum: ${sum} · Average: ${sum.div(numbers.length).toSignificantDigits(AVERAGE_DIGITS)}`;
}

async function copyJson(rows: Row[], columns: Col<Row>[]) {
  try {
    // Keep names separate from values because SQL can return duplicate column names.
    await copyText(JSON.stringify({
      columns: columns.map(c => c.header),
      rows: rows.map(row => columns.map(c => c.accessor(row))),
    }));
    reportSuccess(`Copied ${counted(rows.length, "row")} as JSON`);
  } catch (error) { reportError(error); }
}

function DiskPages(props: { data: string; close: () => void }) {
  const [page, setPage] = createSignal(0);
  const [pages, setPages] = createSignal(0);
  const [pending, setPending] = createSignal(true);
  const [rows, setRows] = createSignal<string[][]>([]);
  const split = props.data.indexOf("\n");
  const headers = props.data.slice(0, split).replace(/\r$/, "").split("\t");
  const sample = sampleRows(props.data);
  const cellClass = headers.map((_, i) => isNumeric(sample, i) ? "num" : undefined);
  let id: number | undefined;
  let closed = false;
  const release = () => { if (id !== undefined) void invoke("close_result", { id }).catch(reportError); };
  onCleanup(() => { closed = true; release(); });
  async function load(next: number) {
    setPending(true);
    try {
      if (id === undefined) {
        const snapshot = await invoke<[number, number]>("snapshot_result", { data: props.data.slice(split + 1) });
        id = snapshot[0];
        if (closed) return release();
        setPages(snapshot[1]);
      }
      const text = await invoke<string>("result_page", { id, page: next });
      if (closed) return;
      setRows(parseTsv("header\n" + text).rows);
      setPage(next);
    } catch (error) {
      if (!closed) { reportError(error); props.close(); }
    } finally { setPending(false); }
  }
  void load(0);
  return <div class="result-table">
    <div class="result-toolbar">
      <button onClick={props.close}>Return to grid</button>
      <button disabled={pending() || !page()} onClick={() => void load(page() - 1)}>Previous</button>
      <span>{pending() ? "Reading snapshot…" : `Page ${page() + 1} / ${pages()}`}</span>
      <button disabled={pending() || page() + 1 >= pages()} onClick={() => void load(page() + 1)}>Next</button>
    </div>
    <div class="table-wrap"><table class="data">
      <thead><tr><For each={headers}>{(h, i) => <th class={cellClass[i()]}>{h}</th>}</For></tr></thead>
      <tbody><For each={rows()}>{row => <tr><For each={row}>{(value, i) => <td class={cellClass[i()]}>{value}</td>}</For></tr>}</For></tbody>
    </table></div>
  </div>;
}

interface TableProps {
  data: string;
  tableKey: string;
  config?: ZeppelinParagraphConfig | null;
  outputIndex: number;
  setChart?: (index: number, chart: ChosenChart) => void;
}

function TableResult(props: TableProps) {
  const [disk, setDisk] = createSignal(false);
  return <Show when={disk()} fallback={<Grid {...props} snapshot={() => setDisk(true)} />}>
    <DiskPages data={props.data} close={() => setDisk(false)} />
  </Show>;
}

function Grid(props: TableProps & { snapshot: () => void }) {
  const [exporting, setExporting] = createSignal<AbortController>();
  onCleanup(() => exporting()?.abort());
  async function save(rows: RowSource<Row>, columns: Col<Row>[]) {
    if (exporting()) return;
    const controller = new AbortController();
    if (rows.length <= EXPORT_BATCH_SIZE) return exportCsv(rows, columns, controller.signal);
    setExporting(controller);
    try { await exportCsv(rows, columns, controller.signal); }
    finally { setExporting(undefined); }
  }
  const choice = chartChoices.get(props.tableKey);
  const [fallback, setFallback] = createSignal(false);
  const [index, setIndex] = createSignal<Uint32Array>();
  const large = () => props.data.length >= WORKER_THRESHOLD && typeof Worker !== "undefined" && !fallback();
  const table = createMemo(() => {
    const data = props.data;
    if (!large()) return parseTsv(data);
    const end = data.indexOf("\n");
    return parseTsv(end < 0 ? data : data.slice(0, end + 1));
  });
  const saved = createMemo(() => choice ? undefined : savedChart(props.config, props.outputIndex, table().headers));
  const [chosenMode, setMode] = createSignal(choice?.mode);
  const sample = createMemo(() => sampleRows(props.data));
  const numericColumns = createMemo(() => table().headers.map((_, i) => isNumeric(sample(), i)));
  // The table of a large result has only the headers.
  const widthRows = () => large() ? sample() : table().rows;
  const column = (index: number): ChartColumn => ({ index, header: table().headers[index] });
  const kept = <T extends ChartColumn>(old: T | undefined) =>
    old && table().headers[old.index] === old.header ? old : undefined;
  const [chosenX, setXAxis] = createSignal(choice?.x);
  const [chosenY, setYAxis] = createSignal(choice?.y);
  // A running cell can send its headers after the grid opens, so the columns are not compared only one time.
  const xAxis = () => kept(chosenX()) ?? saved()?.x;
  const yAxis = () => kept(chosenY()) ?? saved()?.y;
  const defaultX = () => numericColumns().length > 1 && numericColumns().indexOf(true) === 0
    && numericColumns().lastIndexOf(true) === 0 ? 1 : 0;
  const xCol = createMemo(() => xAxis()?.index ?? defaultX());
  const firstValues = () => numericColumns().findIndex((numeric, i) => numeric && i !== xCol());
  const hasValues = () => firstValues() >= 0;
  const defaultY = () => hasValues() ? firstValues() : Math.min(1, table().headers.length - 1);
  const yCol = createMemo(() => {
    const axis = yAxis();
    return axis && (axis.chosen || axis.index !== xCol()) ? axis.index : defaultY();
  });
  const [chosenSplit, setSplit] = createSignal<ChartColumn | typeof NO_SPLIT | undefined>(choice?.split);
  const splitCol = createMemo(() => {
    const chosen = chosenSplit();
    if (chosen === NO_SPLIT) return NO_SPLIT;
    return (kept(chosen) ?? saved()?.split)?.index ?? NO_SPLIT;
  });
  const hasChoice = () => choice !== undefined || [chosenMode(), chosenX(), chosenY(), chosenSplit()].some(value => value !== undefined);
  // The memos of the chart keep it as it is when another field of the config changes, for example the height.
  const mode = createMemo<ChartMode>(() => {
    const chosen = chosenMode();
    if (chosen) return chosen;
    const chart = saved();
    // Without a number the chart is empty. A user who selects a column wants to see the chart.
    return chart && (hasChoice() || hasChartValue(props.data, yCol())) ? chart.mode : "Table";
  });
  function storedAxis(axis: AxisColumn | undefined, index: number): AxisColumn | undefined {
    if (axis?.chosen) return { ...column(index), chosen: true };
    if (mode() === "Table" || (!axis && !hasValues())) return undefined;
    return { ...column(index), chosen: false };
  }
  createEffect(() => {
    // A running cell makes a grid before its headers arrive. That grid must not hide the chart of the note or remove the chosen columns.
    if (!hasChoice() || table().headers.length === 0) return;
    chartChoices.set(props.tableKey, { mode: mode(), x: storedAxis(xAxis(), xCol()), y: storedAxis(yAxis(), yCol()),
      split: splitCol() === NO_SPLIT ? undefined : column(splitCol()) });
  });
  function choose(change: () => void) {
    change();
    props.setChart?.(props.outputIndex, {
      mode: mode(), x: column(xCol()), y: column(yCol()), split: splitCol() === NO_SPLIT ? undefined : column(splitCol()),
    });
  }
  const [query, setQuery] = createSignal("");
  const [filterColumn, setFilterColumn] = createSignal(-1);
  let chartHost: HTMLDivElement | undefined;
  let worker: Worker | undefined;
  let running: number | undefined;
  let queued: IndexRequest | undefined;
  let revision = 0;
  let source: string | undefined;
  function release() {
    worker?.terminate();
    worker = undefined;
    running = undefined;
    queued = undefined;
    source = undefined;
    revision++;
  }
  onCleanup(release);
  createEffect(() => { if (!large()) { release(); setIndex(undefined); } });
  function send(request: IndexRequest) {
    const fail = () => { release(); setFallback(true); };
    try {
      worker ??= new Worker(new URL("../../zeppelin/result.worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = ({ data: result }: MessageEvent<IndexResponse>) => {
        if (result.revision !== running) return;
        running = undefined;
        if (queued) {
          const next = queued;
          queued = undefined;
          return send(next);
        }
        if (result.revision === revision) setIndex(result.offsets);
      };
      worker.onerror = fail;
      running = request.revision;
      worker.postMessage(request);
      if (request.data !== undefined) source = request.data;
    } catch { fail(); }
  }
  const [sort, setSort] = createSignal<SortingState>([], {
    equals: (a, b) => a.length === b.length && a.every((s, i) => s.id === b[i].id && s.desc === b[i].desc),
  });
  createEffect(() => {
    if (!large()) return;
    const request = { query: query(), column: filterColumn(), sorting: sort(), revision: ++revision,
      data: source === props.data ? undefined : props.data };
    setIndex(undefined);
    if (running !== undefined) queued = request;
    else send(request);
  });
  const indexed = createMemo(() => indexedRows(props.data, index() ?? new Uint32Array()));

  const columns = createMemo<Col<Row>[]>(() => table().headers.map((h, i) => ({
    id: `c${i}`, header: h, accessor: (r: Row) => r[i] ?? "", kind: numericColumns()[i] ? "number" : "text",
    width: contentWidth(h, columnValues(widthRows(), row => row[i])),
  })));
  const rows = createMemo(() => {
    const value = query().trim().toLowerCase();
    if (!value) return table().rows;
    const index = filterColumn();
    const includes = (cell: string) => cell.toLowerCase().includes(value);
    return table().rows.filter(row => index < 0 ? row.some(includes) : includes(row[index] ?? ""));
  });

  const sortedRows = createMemo(() => mode() === "Table" ? [] : sortRows(rows(), sort().map(({ id, desc }) => {
    const column = columnIndex(id);
    return { key: (row: Row) => sortKey(row[column] ?? ""), descending: desc };
  })));
  const chartSource = () => large() ? indexed() : sortedRows();
  const [spread, setSpread] = createSignal(false);
  const preview = createMemo(() => {
    if (mode() === "Table") return [];
    const data = chartSource();
    if (!spread() || data.length <= CHART_ROW_LIMIT) return data.slice(0, CHART_ROW_LIMIT);
    const step = (data.length - 1) / (CHART_ROW_LIMIT - 1);
    return Array.from({ length: CHART_ROW_LIMIT }, (_, i) => {
      const row = Math.round(step * i);
      return data.slice(row, row + 1)[0];
    });
  });
  const [drawnChart, setDrawnChart] = createSignal<Chart>();
  const [savingImage, setSavingImage] = createSignal(false);
  async function saveImage() {
    const chart = drawnChart();
    if (!chart || savingImage()) return;
    setSavingImage(true);
    try {
      const { headers } = table();
      if (await saveChartImage(chart, imageName(headers[xCol()], headers[yCol()]))) reportSuccess("Saved the chart");
    } catch (error) { reportError(error); }
    finally { setSavingImage(false); }
  }
  createEffect(() => {
    const m = mode();
    if (m === "Table" || (large() && !index())) return;
    const theme = themeName();
    const name = table().headers[yCol()];
    const sample = preview();
    const xs = sample.map((r) => r[xCol()] ?? "");
    const ys = sample.map(r => chartValue(r[yCol()]));
    const groups = m === "Pie" || splitCol() === NO_SPLIT ? undefined : sample.map((r) => r[splitCol()] ?? "");
    let cancelled = false;
    let chart: Chart | undefined;
    let observer: ResizeObserver | undefined;
    onCleanup(() => { cancelled = true; observer?.disconnect(); setDrawnChart(undefined); chart?.dispose(); });
    void import("./charts").then(({ init }) => {
      if (cancelled || !chartHost) return;
      chart = init(chartHost, undefined, { renderer: "canvas" });
      // An image from before the end of the first animation shows an incomplete chart.
      chart.on("finished", () => { setDrawnChart(chart); });
      chart.setOption(chartOption({ type: CHART_TYPES[m], name, labels: xs, values: ys, groups }, theme, token));
      if (typeof ResizeObserver === "undefined") return;
      // A hidden tab has no width. The chart keeps its size then.
      observer = new ResizeObserver(([entry]) => { if (entry.contentRect.width) chart?.resize(); });
      observer.observe(chartHost);
    }).catch(reportError);
  });

  return (
    <div class="result-table">
      <div class="result-toolbar">
        <Show when={exporting()}>{task =>
          <button onClick={() => task().abort()}>Cancel export</button>
        }</Show>
        <div class="segmented">
          <For each={CHART_MODES}>
            {(m) => (
              <button class={mode() === m ? "active" : ""} onClick={() => choose(() => setMode(m))}>
                {m}
              </button>
            )}
          </For>
        </div>
        <Show when={mode() === "Table"}>
          <Show when={large() && !exporting() && props.data.indexOf("\n") >= 0 && props.data.indexOf("\n") < props.data.length - 1}>
            <button title="Use a temporary disk file in original order. Return to the grid to filter or sort." onClick={props.snapshot}>Disk view</button>
          </Show>
          <select aria-label="Filter column" value={filterColumn()} onChange={e => setFilterColumn(Number(e.currentTarget.value))}>
            <option value="-1">All columns</option>
            <For each={table().headers}>{(h, i) => <option value={i()}>Column: {h}</option>}</For>
          </select>
          <FilterInput placeholder="Filter rows" label="Filter results" value={query()} onChange={setQuery} />
        </Show>
        <Show when={mode() !== "Table"}>
          <Show when={large() && !index()}><span>Preparing chart…</span></Show>
          <Show when={chartSource().length > CHART_ROW_LIMIT}
            fallback={<Show when={query().trim() && (!large() || index())}><span>Filtered: {counted(chartSource().length, "row")}</span></Show>}>
            <select aria-label="Chart preview" value={spread() ? "spread" : "first"}
              onChange={e => setSpread(e.currentTarget.value === "spread")}>
              <option value="first">First rows</option>
              <option value="spread">Evenly spaced rows</option>
            </select>
            <span>{spread() ? "Sample of" : "First"} {CHART_ROW_LIMIT.toLocaleString()} of {counted(chartSource().length, "row")}</span>
          </Show>
          {/* The options can arrive after the choice, and a select ignores a value that has no option yet. */}
          <select onChange={(e) => choose(() => setXAxis({ ...column(Number(e.currentTarget.value)), chosen: true }))}>
            <For each={table().headers}>{(h, i) => <option value={i()} selected={i() === xCol()}>X: {h}</option>}</For>
          </select>
          <select onChange={(e) => choose(() => setYAxis({ ...column(Number(e.currentTarget.value)), chosen: true }))}>
            <For each={table().headers}>{(h, i) => <option value={i()} selected={i() === yCol()}>Y: {h}</option>}</For>
          </select>
          <Show when={mode() !== "Pie" && table().headers.length > 2}>
            <select aria-label="Split by" title="Shows one series for each value of this column. Equal rows are added up."
              onChange={(e) => {
                const index = Number(e.currentTarget.value);
                choose(() => setSplit(index === NO_SPLIT ? NO_SPLIT : column(index)));
              }}>
              <option value={NO_SPLIT} selected={splitCol() === NO_SPLIT}>No split</option>
              <For each={table().headers}>{(h, i) => <option value={i()} selected={i() === splitCol()}>Split: {h}</option>}</For>
            </select>
          </Show>
          <button disabled={!drawnChart() || savingImage()} onClick={() => void saveImage()}>Save image</button>
        </Show>
      </div>
      <Show when={mode() === "Table"} fallback={<div ref={chartHost} class="chart" />}>
        <DataTable
          tableKey={props.tableKey}
          data={rows()}
          columns={columns()}
          rowKey={(_, index) => String(index)}
          pageSize={PAGE_SIZE}
          loading={large() && !index()}
          indexRows={large() ? indexed() : undefined}
          initialSorting={sort()}
          onSort={setSort}
          onExport={save}
          onCopyJson={copyJson}
          selectionSummary={selectionSummary}
          selectionActions={(headers, rows) => <SelectionExport headers={headers} rows={rows} />}
          emptyText="Empty result"
        />
      </Show>
    </div>
  );
}

const TEXT_STEP = 64 * 1024;

/** Stops after the line that passes the limit, because a live log can be long and changes many times each second. */
function terminalText(data: string, limit: number): string {
  let text = "";
  let start = 0;
  while (start < data.length && text.length <= limit) {
    const newline = data.indexOf("\n", start);
    const end = newline < 0 ? data.length : newline;
    text += lastState(data.slice(start, end)) + (newline < 0 ? "" : "\n");
    start = end + 1;
  }
  return text;
}

function TextOutput(props: { data: string }) {
  const [limit, setLimit] = createSignal(TEXT_STEP);
  const text = createMemo(() => terminalText(props.data, limit()));
  const visible = createMemo(() => {
    if (text().length <= limit()) return text();
    const end = /[\uD800-\uDBFF]/.test(text()[limit() - 1]) ? limit() - 1 : limit();
    return text().slice(0, end);
  });
  return <>
    {/* eslint-disable-next-line solid/no-innerhtml -- ansi_up escapes the HTML of the text */}
    <pre class="result-text" innerHTML={ansiFor(themeName()).ansi_to_html(visible())} />
    <Show when={text().length > limit()}>
      <div class="result-more">
        <button onClick={() => setLimit(n => n + TEXT_STEP)}>Show more output</button>
        <button onClick={() => setLimit(props.data.length)}>Show all output</button>
      </div>
    </Show>
  </>;
}

/** The server puts this message after an output that it cut. Its close button needs a script of the server page. */
const CUT_OUTPUT = /^\s*<div class="result-alert[^>]*>.*Output is truncated<\/strong> to (\d+) (bytes|rows)\. Learn more about <strong>([^<]+)<\/strong>.*<\/div>\s*$/s;

interface CutLimit { count: number; unit: string; setting: string }

function cutLimit(html: string): CutLimit | undefined {
  const match = CUT_OUTPUT.exec(html);
  if (!match) return undefined;
  const [, count, unit, setting] = match;
  return { count: Number(count), unit, setting };
}

function HtmlFrame(props: { doc: string }) {
  let observer: ResizeObserver | undefined;
  onCleanup(() => observer?.disconnect());

  // The security policy blocks a link that opens in the frame, and then the output is gone.
  // A link that asks for a new window goes to the Rust side, which opens the browser.
  function sendLinksToBrowser(frame: HTMLIFrameElement) {
    for (const link of frame.contentDocument?.links ?? []) link.target = "_blank";
  }

  function fitFrame(frame: HTMLIFrameElement) {
    observer?.disconnect();
    const body = frame.contentDocument?.body;
    if (!body) return;
    const fit = () => {
      const height = body.scrollHeight;
      frame.style.height = `${height}px`;
      // Content with viewport units grows with the frame, so a fit never ends. Let the frame scroll instead.
      return body.scrollHeight <= height;
    };
    if (!fit() || typeof ResizeObserver === "undefined") return;
    // The body has no width while its tab is hidden. Keep the last height then.
    observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width && !fit()) observer?.disconnect();
    });
    observer.observe(body);
  }

  /** The frame is a separate document, so its clicks do not reach the cell. */
  function sendClicksToCell(frame: HTMLIFrameElement) {
    for (const type of ["click", "dblclick"]) {
      frame.contentDocument?.addEventListener(type, () => frame.dispatchEvent(new MouseEvent(type, { bubbles: true })));
    }
  }

  return <iframe class="result-html" sandbox="allow-same-origin allow-popups" srcdoc={props.doc}
    onLoad={(e) => { sendLinksToBrowser(e.currentTarget); sendClicksToCell(e.currentTarget); fitFrame(e.currentTarget); }} />;
}

const MIN_OUTPUT_HEIGHT = 80;
const MAX_OUTPUT_HEIGHT = 4000;
const HEIGHT_KEY_STEP = 20;
const END_TOLERANCE = 8;
const RESIZABLE_TYPES = ["TEXT", "TABLE", "HTML"];

function OutputBox(props: {
  label: string; output: ZeppelinMsg; resizable: boolean; height?: number; setHeight: (height: number) => void; children: JSX.Element;
}) {
  let box!: HTMLDivElement;
  const [preview, setPreview] = createSignal<number>();
  const height = () => props.resizable ? preview() ?? props.height : undefined;
  const isText = () => (props.output.type ?? "TEXT") === "TEXT";
  let isAtEnd = true;
  createEffect(on(() => props.output.data, () => {
    if (isText() && isAtEnd) box.scrollTop = box.scrollHeight;
  }, { defer: true }));
  return <>
    <div ref={box} class="output-box" classList={{ text: isText(), sized: height() !== undefined }}
      onScroll={() => { isAtEnd = box.scrollHeight - box.clientHeight - box.scrollTop <= END_TOLERANCE; }}
      style={{ height: height() === undefined ? undefined : `${height()}px` }}>
      {props.children}
    </div>
    <Show when={props.resizable}>
      <ResizeHandle orientation="horizontal" label={props.label}
        value={height() ?? DEFAULT_OUTPUT_HEIGHT} valueText={height() === undefined ? "Automatic" : undefined}
        min={MIN_OUTPUT_HEIGHT} max={MAX_OUTPUT_HEIGHT} step={HEIGHT_KEY_STEP}
        measure={() => ({ value: box.getBoundingClientRect().height, pxPerUnit: 1 })}
        preview={setPreview}
        // Zeppelin uses the default height for "no choice", so a chosen height must be different.
        save={chosen => props.setHeight(chosen === DEFAULT_OUTPUT_HEIGHT ? chosen + 1 : chosen)}
        onReset={() => props.setHeight(DEFAULT_OUTPUT_HEIGHT)} />
    </Show>
  </>;
}

export default function ResultView(props: Props) {
  const code = () => props.results?.code;
  const msgs = () => props.results?.msg ?? [];
  const failure = createMemo(() => failureDetails(props.results));
  const line = createMemo(() => failureLine(props.results, props.source ?? ""));
  const servers = createMemo(() => state.connections.filter(c => c.type === "spark-history" && c.enabled !== false && c.url));

  // The frame is a separate document, so it gets the colors and the fonts of the theme as plain values.
  function htmlDoc(data: string): string {
    const scheme = themeName();
    return `<!doctype html><html><head><style>
      :root{color-scheme:${scheme}}
      body{margin:0;padding:0;background:${token("--content")};color:${token("--text")};font:13px ${token("--ui-font")};-webkit-font-smoothing:antialiased}
      body>:first-child,body>:first-child>:first-child{margin-top:0}
      body>:last-child,body>:last-child>:last-child{margin-bottom:0}
      a{color:${token("--accent")}}
      ::selection{background:color-mix(in srgb,${token("--accent")} 35%,transparent)}
      img[src^="data:image/png"]{background:#fff}
      code,pre{font:${token("--code-size")} ${token("--mono")};color:${token("--text")}}
      </style></head><body>${data}</body></html>`;
  }

  return (
    <div class={`paragraph-result ${code() === "ERROR" ? "error" : ""}`}>
      <Show when={failure()}>{details =>
        <aside class="note-failure">
          <strong>Cause</strong> {details().cause}
          <Show when={details().check}>{check => <div>{check()}</div>}</Show>
          <Show when={props.select && line()}>{hit =>
            <button onClick={() => props.select?.(hit().from, hit().to, props.source!)}>Go to line {hit().number}</button>
          }</Show>
          <Show when={details().application}>
            <For each={servers()}>{server =>
              <div>{server.name}
                <For each={historyLinks(server.url!, details())}>{link =>
                  <button title={link.url} onClick={() => void openLink(link.url)}>{link.label}</button>
                }</For>
              </div>
            }</For>
          </Show>
        </aside>
      }</Show>
      {/* The box stays when an output changes, so a drag of its handle continues. */}
      <Index each={failure()?.isWholeOutput ? [] : msgs()}>
        {(output, i) => (
          <OutputBox
            label={`Height of output ${i + 1}`}
            output={output()}
            resizable={!!props.setHeight && RESIZABLE_TYPES.includes(output().type ?? "TEXT")}
            height={outputHeight(props.config, i, output().type)}
            setHeight={height => props.setHeight?.(i, height, output().type)}
          >
            <Show when={output()} keyed>
              {msg => <>
                <Show when={(msg.type ?? "TEXT") === "TEXT"}>
                  <TextOutput data={msg.data ?? ""} />
                </Show>
                <Show when={msg.type === "TABLE"}>
                  <TableResult data={msg.data ?? ""} tableKey={`${props.noteKey}:${props.paragraphId}:${i}`}
                    config={props.config} outputIndex={i} setChart={props.setChart} />
                </Show>
                <Show when={msg.type === "HTML"}>
                  <Show when={cutLimit(msg.data ?? "")} fallback={<HtmlFrame doc={htmlDoc(msg.data ?? "")} />}>{limit =>
                    <p class="result-cut">
                      Zeppelin cut the output at {limit().count.toLocaleString()} {limit().unit}.
                      To see more, increase <code>{limit().setting}</code> on the server.
                    </p>
                  }</Show>
                </Show>
                <Show when={msg.type === "IMG"}>
                  <img class="result-img" src={`data:image/png;base64,${msg.data ?? ""}`} alt="" />
                </Show>
                <Show when={!["TEXT", "TABLE", "HTML", "IMG"].includes(msg.type ?? "TEXT")}>
                  <pre class="result-text">{msg.data}</pre>
                </Show>
              </>}
            </Show>
          </OutputBox>
        )}
      </Index>
      <Show when={code() === "ERROR" && msgs().length === 0}>
        <pre class="result-text error">Execution failed</pre>
      </Show>
    </div>
  );
}
