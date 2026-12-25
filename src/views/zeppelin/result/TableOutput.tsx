import { createMemo, createSignal, onCleanup, Show } from "solid-js";
import type { SortingState } from "@tanstack/solid-table";
import { columnValues, contentWidth } from "../../../components/contentWidth";
import DataTable, { type Col, type RowSource } from "../../../components/DataTable";
import FilterInput from "../../../components/FilterInput";
import Segmented from "../../../components/Segmented";
import { copyText } from "../../../contextmenu";
import { EXPORT_BATCH_SIZE, exportCsv } from "../../../csv";
import { counted } from "../../../format";
import { sortKey, sortRows } from "../../../sortOrder";
import { reportError, reportSuccess } from "../../../status";
import { parseTsv } from "../../../zeppelin/helpers";
import { columnIndex } from "../../../zeppelin/resultIndex";
import { CHART_ROW_LIMIT, isNumeric, sampleRows } from "../../../zeppelin/resultSample";
import type { ChosenChart } from "../../../zeppelin/savedChart";
import { selectionSummary } from "../../../zeppelin/selectionSummary";
import type { ZeppelinParagraphConfig } from "../../../zeppelin/types";
import { CHART_MODES, createChartChoice, NO_SPLIT } from "./chartChoice";
import { createChartDrawing } from "./chartDrawing";
import ColumnSelect from "./ColumnSelect";
import DiskPages from "./DiskPages";
import { createRowIndex } from "./rowIndex";
import SelectionExport from "./SelectionExport";

const PAGE_SIZE = 100;
const ALL_COLUMNS = -1;
const MIN_SPLIT_COLUMNS = 3;
type Row = string[];

interface Props {
  data: string;
  tableKey: string;
  config?: ZeppelinParagraphConfig | null;
  outputIndex: number;
  setChart?: (index: number, chart: ChosenChart) => void;
}

async function copyJson(rows: Row[], columns: Col<Row>[]) {
  try {
    // Keep names separate from values because SQL can return duplicate column names.
    await copyText(JSON.stringify({
      columns: columns.map((c) => c.header),
      rows: rows.map((row) => columns.map((c) => c.accessor(row))),
    }));
    reportSuccess(`Copied ${counted(rows.length, "row")} as JSON`);
  } catch (error) {
    reportError(error);
  }
}

const isSameSort = (a: SortingState, b: SortingState) =>
  a.length === b.length && a.every((s, i) => s.id === b[i].id && s.desc === b[i].desc);

function evenlySpaced(rows: RowSource<Row>, count: number): Row[] {
  const step = (rows.length - 1) / (count - 1);
  return Array.from({ length: count }, (_, i) => {
    const row = Math.round(step * i);
    return rows.slice(row, row + 1)[0];
  });
}

/** The export of a long result. The user can cancel it, and it stops when the result closes. */
function createExport() {
  const [running, setRunning] = createSignal<AbortController>();
  onCleanup(() => running()?.abort());
  async function save(rows: RowSource<Row>, columns: Col<Row>[]) {
    if (running()) return;
    const controller = new AbortController();
    if (rows.length <= EXPORT_BATCH_SIZE) return exportCsv(rows, columns, controller.signal);
    setRunning(controller);
    try { await exportCsv(rows, columns, controller.signal); }
    finally { setRunning(undefined); }
  }
  return { running, save };
}

function Grid(props: Props & { onOpenDisk: () => void }) {
  const [query, setQuery] = createSignal("");
  const [pickedColumn, setPickedColumn] = createSignal(ALL_COLUMNS);
  const [sort, setSort] = createSignal<SortingState>([], { equals: isSameSort });
  const [isSpread, setIsSpread] = createSignal(false);
  const csv = createExport();

  // The next run can have fewer columns.
  const filterColumn = (): number => (pickedColumn() < headers().length ? pickedColumn() : ALL_COLUMNS);
  const headerEnd = () => props.data.indexOf("\n");
  const headerLine = createMemo(() => (headerEnd() < 0 ? props.data : props.data.slice(0, headerEnd() + 1)));
  const headers = createMemo(() => parseTsv(headerLine()).headers);
  const index = createRowIndex({ data: () => props.data, query, column: filterColumn, sorting: sort });
  const allRows = createMemo(() => (index.isLarge() ? [] : parseTsv(props.data).rows));
  const sample = createMemo(() => sampleRows(props.data));
  const numericColumns = createMemo(() => headers().map((_, i) => isNumeric(sample(), i)));
  const isIndexing = () => index.isLarge() && !index.isReady();
  const hasRowsOnDisk = () => index.isLarge() && !csv.running() && headerEnd() >= 0 && headerEnd() < props.data.length - 1;

  const choice = createChartChoice({
    tableKey: props.tableKey, config: () => props.config, outputIndex: props.outputIndex, data: () => props.data,
    headers, numericColumns, onChoose: (chart) => props.setChart?.(props.outputIndex, chart),
  });

  const columns = createMemo<Col<Row>[]>(() => {
    const widthRows = index.isLarge() ? sample() : allRows();
    return headers().map((header, i) => ({
      id: `c${i}`, header, accessor: (row: Row) => row[i] ?? "", kind: numericColumns()[i] ? "number" : "text",
      width: contentWidth(header, columnValues(widthRows, (row) => row[i])),
    }));
  });
  const rows = createMemo(() => {
    const text = query().trim().toLowerCase();
    if (!text) return allRows();
    const column = filterColumn();
    const hasText = (cell: string) => cell.toLowerCase().includes(text);
    return allRows().filter((row) => (column === ALL_COLUMNS ? row.some(hasText) : hasText(row[column] ?? "")));
  });

  const sortedRows = createMemo(() => (choice.mode() === "Table" ? [] : sortRows(rows(), sort().map(({ id, desc }) => {
    const column = columnIndex(id);
    return { key: (row: Row) => sortKey(row[column] ?? ""), descending: desc };
  }))));
  const chartSource = (): RowSource<Row> => (index.isLarge() ? index.rows() : sortedRows());
  const chartRows = createMemo(() => {
    if (choice.mode() === "Table") return [];
    const source = chartSource();
    return isSpread() && source.length > CHART_ROW_LIMIT ? evenlySpaced(source, CHART_ROW_LIMIT) : source.slice(0, CHART_ROW_LIMIT);
  });
  const chart = createChartDrawing({ choice, headers, rows: chartRows, isReady: () => !isIndexing() });

  const TableControls = () => (
    <>
      <Show when={hasRowsOnDisk()}>
        <button title="Use a temporary disk file in original order. Return to the grid to filter or sort." onClick={() => props.onOpenDisk()}>Disk view</button>
      </Show>
      <ColumnSelect label="Filter column" prefix="Column" headers={headers()} value={filterColumn()} onPick={setPickedColumn}>
        <option value={ALL_COLUMNS}>All columns</option>
      </ColumnSelect>
      <FilterInput placeholder="Filter rows" label="Filter results" value={query()} onChange={setQuery} />
    </>
  );

  const ChartRowCount = () => (
    <Show when={chartSource().length > CHART_ROW_LIMIT}
      fallback={<Show when={query().trim() && !isIndexing()}><span>Filtered: {counted(chartSource().length, "row")}</span></Show>}>
      <select aria-label="Chart preview" value={isSpread() ? "spread" : "first"}
        onChange={(e) => setIsSpread(e.currentTarget.value === "spread")}>
        <option value="first">First rows</option>
        <option value="spread">Evenly spaced rows</option>
      </select>
      <span>{isSpread() ? "Sample of" : "First"} {CHART_ROW_LIMIT.toLocaleString()} of {counted(chartSource().length, "row")}</span>
    </Show>
  );

  const ChartControls = () => (
    <>
      <Show when={isIndexing()}><span>Preparing chart…</span></Show>
      <ChartRowCount />
      <ColumnSelect label="X axis" prefix="X" headers={headers()} value={choice.xCol()} onPick={choice.chooseX} />
      <ColumnSelect label="Y axis" prefix="Y" headers={headers()} value={choice.yCol()} onPick={choice.chooseY} />
      <Show when={choice.mode() !== "Pie" && headers().length >= MIN_SPLIT_COLUMNS}>
        <ColumnSelect label="Split by" prefix="Split" headers={headers()} value={choice.splitCol()} onPick={choice.chooseSplit}
          title="Shows one series for each value of this column. Equal rows are added up.">
          <option value={NO_SPLIT}>No split</option>
        </ColumnSelect>
      </Show>
      <button disabled={!chart.canSave()} onClick={() => void chart.saveImage()}>Save image</button>
    </>
  );

  return (
    <div class="result-table">
      <div class="result-toolbar">
        <Show when={csv.running()}>
          {(task) => <button onClick={() => task().abort()}>Cancel export</button>}
        </Show>
        <Segmented label="View of the result" choices={CHART_MODES} value={choice.mode()} onPick={choice.chooseMode} />
        <Show when={choice.mode() === "Table"} fallback={<ChartControls />}><TableControls /></Show>
      </div>
      <Show when={choice.mode() === "Table"} fallback={<div ref={chart.ref} class="chart" />}>
        <DataTable
          tableKey={props.tableKey}
          data={rows()}
          columns={columns()}
          rowKey={(_, position) => String(position)}
          pageSize={PAGE_SIZE}
          loading={isIndexing()}
          indexRows={index.isLarge() ? index.rows() : undefined}
          initialSorting={sort()}
          onSort={setSort}
          onExport={csv.save}
          onCopyJson={copyJson}
          selectionSummary={selectionSummary}
          selectionActions={(selected, cells) => <SelectionExport headers={selected} rows={cells} />}
          emptyText="Empty result"
        />
      </Show>
    </div>
  );
}

/** A table result as a grid, as a chart, or as the pages of a file. */
export default function TableOutput(props: Props) {
  const [isOnDisk, setIsOnDisk] = createSignal(false);
  return (
    // The file has the rows from one moment, so new rows need a new file.
    <Show when={isOnDisk() && props.data} keyed fallback={<Grid {...props} onOpenDisk={() => setIsOnDisk(true)} />}>
      {(data) => <DiskPages data={data} close={() => setIsOnDisk(false)} />}
    </Show>
  );
}
