import { createEffect, createMemo, createSignal, For, Index, on, onCleanup, onMount, Show, JSX } from "solid-js";
import {
  createSolidTable,
  getCoreRowModel,
  getSortedRowModel,
  type ColumnDef,
  type ColumnSizingState,
  type Row,
  type SortingState,
  type VisibilityState,
} from "@tanstack/solid-table";
import { createVirtualizer } from "@tanstack/solid-virtual";
import { formatBytes, formatDuration, formatTime, statusLabel, type StatusTone } from "../format";
import StatusIcon from "./StatusIcon";
import { createRowSelection, type RowSelectionProps } from "./rowSelection";
import { compareSortKeys, sortKey, type SortKey } from "../sortOrder";
import { setSetting, setting } from "../store";
import { ColumnsButton, registerTable, unregisterTable } from "./ColumnsChooser";
import { copyText, openContextMenu } from "../contextmenu";
import { openLink } from "../links";
import type { MenuItem } from "./PopupMenu";
import { reportError, trackLoading } from "../status";
import { exportCsv } from "../csv";

const SCROLL_SPACE = 160;
// A longer table keeps only the rows near the visible part in the page.
const VIRTUAL_MIN_ROWS = 200;
const VIRTUAL_OVERSCAN = 15;
// The same value as --table-row-h in styles.css.
const ROW_HEIGHT = 30;
const HEADER_HEIGHT = 30;

export type CellKind =
  | "text" | "number" | "date" | "duration" | "bytes" | "status" | "progress" | "link";

export interface Col<T> {
  id: string;
  header: string;
  accessor: (row: T) => unknown;
  /** The value for the sort when the text of the accessor has a different order. */
  sortValue?: (row: T) => unknown;
  kind?: CellKind;
  progressTotal?: (row: T) => number;
  /** The address that a click on the text of a link cell opens in the browser. */
  href?: (row: T) => string | null | undefined;
  /** The tone of a status that has a special meaning in one service. */
  tone?: (row: T) => StatusTone | undefined;
  width?: number;
  /** The cell shows only the start of a longer text. A copy has the complete text. */
  maxChars?: number;
  defaultHidden?: boolean;
}

export type RowSource<T> = { length: number; slice(start?: number, end?: number): T[] };

interface DataTableProps<T> extends RowSelectionProps {
  tableKey: string;
  data: T[];
  columns: Col<T>[];
  rowKey: (row: T, index: number) => string;
  pageSize?: number;
  indexRows?: RowSource<T>;
  onSort?: (sort: SortingState) => void;
  onExport?: (rows: RowSource<T>, columns: Col<T>[]) => void;
  onCopyJson?: (rows: T[], columns: Col<T>[]) => void;
  selectionSummary?: (cells: string[][]) => string;
  selectionActions?: (headers: string[], cells: string[][]) => JSX.Element;
  emptyText?: string;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  selectedKey?: string | null;
  onSelect?: (row: T) => void;
  /** Runs on a double-click, and on Enter for the selected row. */
  onOpen?: (row: T) => void;
  rowMenu?: (row: T) => MenuItem[];
  /** The menu of a selection with more than one row. The rows are in the displayed order. */
  rowsMenu?: (rows: T[]) => MenuItem[];
  onRowDragStart?: (row: T, event: DragEvent) => void;
  filter?: string;
  hideChooser?: boolean;
  initialSorting?: SortingState;
}

export function columnWidth<T>(c: Col<T>): number {
  return c.kind === "status" ? Math.max(c.width ?? 140, 120) : c.width ?? 140;
}

export function tableMinWidth<T>(columns: Col<T>[], extra = 0): number {
  return columns.reduce((sum, c) => sum + columnWidth(c), extra);
}

function cellText(kind: CellKind, raw: unknown): string {
  if (raw == null) return "—";
  if (typeof raw === "object") return "—";
  switch (kind) {
    case "date": return formatTime(raw as string | number);
    case "duration": return formatDuration(Number(raw));
    case "bytes": return formatBytes(Number(raw));
    default: return String(raw);
  }
}

const cellSortKey = <T,>(col: Col<T>, row: T) => sortKey(String((col.sortValue ?? col.accessor)(row) ?? ""));

// A spreadsheet reads a quoted cell as one cell, also with a line break in it.
const tsvLine = (cells: string[]) =>
  cells.map((text) => (/[\t\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text)).join("\t");

function Cell<T>(props: { col: Col<T>; row: T; offset?: string; marked: boolean; span?: number }) {
  const raw = () => {
    const value = props.col.accessor(props.row);
    return typeof value === "string" && props.col.maxChars ? value.slice(0, props.col.maxChars) : value;
  };
  const kind = () => props.col.kind ?? "text";
  const title = () => {
    const v = raw();
    if (v == null) return undefined;
    return typeof v === "object" ? JSON.stringify(v) : String(v);
  };
  return (
    <td class={kind() === "number" ? "num" : ""} title={title()} colSpan={props.span}
      classList={{ frozen: props.offset !== undefined, marked: props.marked }} style={{ left: props.offset }}>
      {renderCell(kind(), raw(), props)}
    </td>
  );
}

function renderCell<T>(kind: CellKind, raw: unknown, props: { col: Col<T>; row: T }): JSX.Element {
  switch (kind) {
    case "status": {
      const text = raw == null ? "—" : String(raw);
      return (
        <span class="status-cell">
          <StatusIcon status={text} tone={props.col.tone?.(props.row)} />
          {statusLabel(text)}
        </span>
      );
    }
    case "progress": {
      const done = Number(raw ?? 0);
      const total = props.col.progressTotal ? props.col.progressTotal(props.row) : 0;
      const pct = total > 0 ? Math.min(100, (done / total) * 100) : 0;
      return (
        <span class="progress-cell">
          {`${done}/${total}`}
          <span class="progress-bar"><span class="fill" style={{ width: `${pct}%` }} /></span>
        </span>
      );
    }
    case "link": {
      const url = props.col.href?.(props.row);
      return <span class="link" onClick={() => { if (url) void openLink(url); }}>{cellText(kind, raw)}</span>;
    }
    default:
      return <>{cellText(kind, raw)}</>;
  }
}

export default function DataTable<T>(props: DataTableProps<T>) {
  const visibilityKey = () => `columns:${props.tableKey}`;
  const initialVisibility = (): VisibilityState => {
    const saved = setting<VisibilityState | null>(visibilityKey(), null);
    if (saved) return saved;
    const v: VisibilityState = {};
    for (const c of props.columns) if (c.defaultHidden) v[c.id] = false;
    return v;
  };
  const [visibility, setVisibility] = createSignal<VisibilityState>(initialVisibility());
  const widthsKey = () => `widths:${props.tableKey}`;
  const [widths, setWidths] = createSignal(setting<ColumnSizingState>(widthsKey(), {}));
  let wrap: HTMLDivElement | undefined;
  trackLoading(() => props.loading);

  const columnDefs = createMemo<ColumnDef<T>[]>(
    () => props.columns.map((c) => {
      // A sort compares each row many times.
      const keys = new WeakMap<Row<T>, SortKey>();
      const keyOf = (row: Row<T>) => {
        const known = keys.get(row);
        if (known) return known;
        const key = cellSortKey(c, row.original);
        keys.set(row, key);
        return key;
      };
      return {
        id: c.id,
        header: c.header,
        accessorFn: c.accessor,
        size: columnWidth(c),
        sortingFn: (a, b) => compareSortKeys(keyOf(a), keyOf(b)),
        sortUndefined: false,
      };
    }),
  );

  const visibleData = createMemo(() => {
    const q = (props.filter ?? "").trim().toLowerCase();
    if (!q) return props.data;
    return props.data.filter((r) =>
      props.columns.some((c) => {
        const v = c.accessor(r);
        return v != null && typeof v !== "object" && String(v).toLowerCase().includes(q);
      }),
    );
  });

  const [page, setPage] = createSignal(0);
  const [sorting, setSorting] = createSignal<SortingState>(props.initialSorting ?? []);
  createEffect(() => props.onSort?.(sorting()));
  // Build TanStack row objects only for the visible page. Exports use the full sorted result.
  const ordered = createMemo(() => {
    if (props.indexRows) return props.indexRows;
    const rows = visibleData();
    if (!props.pageSize || !sorting().length) return rows;
    const keys = sorting().flatMap(sort => {
      const col = props.columns.find(c => c.id === sort.id);
      return col ? [{ col, direction: sort.desc ? -1 : 1 }] : [];
    });
    const keyed = rows.map(row => ({ row, values: keys.map(({ col }) => cellSortKey(col, row)) }));
    keyed.sort((a, b) => {
      for (const [i, { direction }] of keys.entries()) {
        const compared = compareSortKeys(a.values[i], b.values[i]);
        if (compared) return compared * direction;
      }
      return 0;
    });
    return keyed.map(({ row }) => row);
  });
  const windowRows = createMemo(() => {
    const size = props.pageSize;
    return size ? ordered().slice(page() * size, (page() + 1) * size) : visibleData();
  });
  const table = createSolidTable<T>({
    get data() { return windowRows(); },
    get columns() { return columnDefs(); },
    getRowId: (row, index) => props.rowKey(row, index),
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    manualSorting: !!props.pageSize,
    onSortingChange: updater => setSorting(updater),
    state: {
      get columnVisibility() { return visibility(); },
      get sorting() { return sorting(); },
      get columnSizing() { return widths(); },
    },
    onColumnSizingChange: (updater) => {
      const next = typeof updater === "function" ? updater(widths()) : updater;
      setWidths(next);
      setSetting(widthsKey(), next);
    },
    onColumnVisibilityChange: (updater) => {
      const next = typeof updater === "function" ? updater(visibility()) : updater;
      setVisibility(next);
      setSetting(visibilityKey(), { ...next });
    },
    columnResizeMode: "onChange",
    enableColumnResizing: true,
  });

  registerTable(props.tableKey, table as never);
  onCleanup(() => unregisterTable(props.tableKey));

  const flatRows = () => table.getRowModel().rows;
  const selection = createRowSelection(props, () => flatRows().map((r) => r.id));
  const pages = () => props.pageSize ? Math.ceil(ordered().length / props.pageSize) : 1;
  const isLong = createMemo(() => !props.pageSize && flatRows().length > VIRTUAL_MIN_ROWS);
  const virtualizer = createMemo(() => isLong() ? createVirtualizer<HTMLDivElement, HTMLTableRowElement>({
    get count() { return flatRows().length; },
    getScrollElement: () => wrap ?? null,
    estimateSize: () => ROW_HEIGHT,
    overscan: VIRTUAL_OVERSCAN,
    scrollPaddingStart: HEADER_HEIGHT,
  }) : undefined);
  const windowed = () => virtualizer()?.getVirtualItems();
  const displayed = createMemo(() => {
    const rows = flatRows();
    return windowed()?.flatMap((item) => rows[item.index] ?? []) ?? rows;
  });
  const spaceAbove = () => windowed()?.[0]?.start ?? 0;
  const spaceBelow = () => (virtualizer()?.getTotalSize() ?? 0) - (windowed()?.at(-1)?.end ?? 0);
  const exportRows = () => {
    if (!props.pageSize) return flatRows().map(r => r.original);
    const data = ordered();
    return Array.isArray(data) ? data : data.slice();
  };
  if (props.pageSize) createEffect(on(ordered, () => setPage(0)));

  function scrollVertically(container: HTMLElement, el: HTMLElement): void {
    const top = el.offsetTop;
    const bottom = top + el.offsetHeight;
    if (top - HEADER_HEIGHT < container.scrollTop) container.scrollTop = top - HEADER_HEIGHT;
    else if (bottom > container.scrollTop + container.clientHeight) {
      container.scrollTop = bottom - container.clientHeight;
    }
  }

  /** The row from which the arrow keys move. */
  const currentKey = () => (selection.isOn() ? selection.last() : props.selectedKey);
  const isSelected = (id: string) => (selection.isOn() ? selection.has(id) : props.selectedKey === id);

  function selectRow(row: Row<T>) {
    if (selection.isOn()) selection.selectOne(row.id);
    else props.onSelect?.(row.original);
  }

  function onKeyDown(e: KeyboardEvent) {
    if (props.selectionSummary) {
      if (e.target === e.currentTarget) rangeKey(e);
      return;
    }
    if (e.target === e.currentTarget && selection.handleKey(e)) return;
    const rows = flatRows();
    if (e.key === "Enter" && e.target === e.currentTarget) {
      const key = selection.isOn() ? selection.only() : props.selectedKey;
      const row = rows.find((r) => r.id === key);
      if (row) props.onOpen?.(row.original);
      return;
    }
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    if (rows.length === 0) return;
    e.preventDefault();
    const index = rows.findIndex((r) => r.id === currentKey());
    const next = e.key === "ArrowDown"
      ? Math.min(index + 1, rows.length - 1)
      : Math.max(index - 1, 0);
    if (selection.isOn() && e.shiftKey) return selection.extendTo(rows[next].id);
    selectRow(rows[next]);
  }

  function showRow(index: number, id: string) {
    const long = virtualizer();
    if (long) return long.scrollToIndex(index);
    const el = Array.from(wrap?.querySelectorAll<HTMLElement>("tr[data-row]") ?? []).find((r) => r.dataset.row === id);
    if (el) scrollVertically(wrap!, el);
  }

  let shownKey: string | null | undefined;
  createEffect(() => {
    const key = currentKey();
    if (key === shownKey) return;
    const index = key == null ? -1 : flatRows().findIndex((r) => r.id === key);
    // The row of a link can come later. A refresh must not scroll back to a row that the user saw.
    if (key != null && index < 0) return;
    shownKey = key;
    if (key != null) requestAnimationFrame(() => showRow(index, key));
  });

  const visibleCols = createMemo(() => props.columns.filter((c) => visibility()[c.id] !== false));
  type Point = { row: number; col: number };
  const [range, setRange] = createSignal<{ start: Point; end: Point }>();
  const bounds = createMemo(() => {
    const r = range();
    if (!r) return;
    return {
      top: Math.min(r.start.row, r.end.row), bottom: Math.max(r.start.row, r.end.row),
      left: Math.min(r.start.col, r.end.col), right: Math.max(r.start.col, r.end.col),
    };
  });
  const marked = (row: number, col: number) => {
    const b = bounds();
    return !!b && row >= b.top && row <= b.bottom && col >= b.left && col <= b.right;
  };
  const selectedColumns = createMemo(() => {
    const b = bounds();
    return b ? visibleCols().slice(b.left, b.right + 1) : [];
  });
  const cells = createMemo(() => {
    const b = bounds();
    if (!b) return [];
    const cols = selectedColumns();
    return displayed().slice(b.top, b.bottom + 1).map(r => cols.map(c => String(c.accessor(r.original) ?? "")));
  });
  function copyRange() {
    void copyText(cells().map(tsvLine).join("\n")).catch(reportError);
  }
  function selectCell(e: MouseEvent, extend: boolean) {
    const td = (e.target as HTMLElement).closest("td");
    if (!td) return;
    const end = { row: (td.parentElement as HTMLTableRowElement).sectionRowIndex, col: td.cellIndex };
    const start = extend ? range()?.start ?? end : end;
    setRange({ start, end });
  }
  function rangeKey(e: KeyboardEvent) {
    const current = range();
    if (e.altKey) return;
    if (!current) {
      if (!e.key.startsWith("Arrow") || !displayed().length || !visibleCols().length) return;
      e.preventDefault();
      const first = { row: 0, col: 0 };
      setRange({ start: first, end: first });
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c") {
      e.preventDefault();
      return copyRange();
    }
    if (e.key === "Escape") {
      e.preventDefault();
      return setRange(undefined);
    }
    if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) return;
    e.preventDefault();
    const row = current.end.row + Number(e.key === "ArrowDown") - Number(e.key === "ArrowUp");
    const col = current.end.col + Number(e.key === "ArrowRight") - Number(e.key === "ArrowLeft");
    const td = (e.currentTarget as HTMLTableElement).tBodies[0].rows[row]?.cells[col];
    if (!td) return;
    const end = { row, col };
    setRange({ start: e.shiftKey ? current.start : end, end });
    td.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }
  if (props.selectionSummary) createEffect(on([displayed, visibleCols], () => setRange(undefined)));
  const [freeze, setFreeze] = createSignal(0);
  const [viewport, setViewport] = createSignal(Infinity);
  onMount(() => {
    if (!props.onExport || !wrap || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setViewport(entry.contentRect.width));
    observer.observe(wrap);
    onCleanup(() => observer.disconnect());
  });
  const limit = createMemo(() => {
    if (!props.onExport) return 0;
    let available = viewport() - SCROLL_SPACE;
    const cols = visibleCols();
    for (let i = 0; i < cols.length - 1; i++) {
      available -= table.getColumn(cols[i].id)!.getSize();
      if (available < 0) return i;
    }
    return Math.max(0, cols.length - 1);
  });
  const offsets = createMemo(() => {
    const positions = new Map<string, string>();
    if (!freeze()) return positions;
    let left = 0;
    for (const col of visibleCols().slice(0, Math.min(freeze(), limit()))) {
      positions.set(col.id, `${left}px`);
      left += table.getColumn(col.id)!.getSize();
    }
    return positions;
  });

  function exportAll(cols: Col<T>[]) {
    if (props.onExport) return props.onExport(props.pageSize ? ordered() : exportRows(), cols);
    void exportCsv(exportRows(), cols.map((c) => ({
      header: c.header,
      accessor: (row: T) => c.accessor(row) == null ? "" : cellText(c.kind ?? "text", c.accessor(row)),
    })));
  }

  function rowContextMenu(e: MouseEvent, tableRow: Row<T>) {
    if (props.rowsMenu && selection.isSeveral() && selection.has(tableRow.id)) {
      const rows = flatRows().filter((r) => selection.has(r.id)).map((r) => r.original);
      return openContextMenu(e, props.rowsMenu(rows));
    }
    selectRow(tableRow);
    const row = tableRow.original;
    const td = (e.target as HTMLElement).closest("td");
    const cellIndex = td ? Array.from(td.parentElement!.children).indexOf(td) : -1;
    const cols = visibleCols();
    const tsv = (r: T) => tsvLine(cols.map((c) => cellText(c.kind ?? "text", c.accessor(r))));
    const items: MenuItem[] = [];
    if (cellIndex >= 0 && cellIndex < cols.length) {
      const col = cols[cellIndex];
      items.push({
        label: `Copy "${col.header}"`,
        onClick: () => void copyText(cellText(col.kind ?? "text", col.accessor(row))),
      });
    }
    items.push(
      { label: "Copy Row", onClick: () => void copyText(tsv(row)) },
      {
        label: "Copy All Rows",
        onClick: () => void copyText(
          tsvLine(cols.map((c) => c.header)) + "\n" +
          exportRows().map(tsv).join("\n")),
      },
      { label: "Export All Rows as CSV…", onClick: () => exportAll(cols) },
    );
    const extra = props.rowMenu?.(row);
    if (extra?.length) items.push({ label: "", separator: true }, ...extra);
    openContextMenu(e, items);
  }

  return (
    <>
      <div class="table-wrap" ref={wrap}>
        <Show when={props.error}>
          <div class="error-banner">
            <span class="msg">{props.error}</span>
            <Show when={props.onRetry}><button onClick={() => props.onRetry?.()}>Retry</button></Show>
          </div>
        </Show>
        <table
          class="data"
          tabIndex={0}
          role={selection.isOn() ? "grid" : undefined}
          aria-multiselectable={selection.isOn() ? true : undefined}
          onKeyDown={onKeyDown}
          onMouseDown={e => {
            if (selection.isOn() && e.shiftKey && e.button === 0 && (e.target as HTMLElement).closest("td")) {
              // The browser would select the text between the two clicks.
              e.preventDefault();
              e.currentTarget.focus({ preventScroll: true });
              return;
            }
            if (!props.selectionSummary || e.button !== 0 || !(e.target as HTMLElement).closest("td")) return;
            e.preventDefault();
            e.currentTarget.focus({ preventScroll: true });
            selectCell(e, e.shiftKey);
          }}
          onMouseOver={e => {
            if (props.selectionSummary && range() && e.buttons === 1 && document.activeElement === e.currentTarget) selectCell(e, true);
          }}
          style={{
            "min-width": `${tableMinWidth(
              props.columns.filter((c) => visibility()[c.id] !== false),
              props.hideChooser ? 0 : 28,
            )}px`,
          }}
        >
          <thead>
            <Index each={table.getHeaderGroups()}>
              {(hg) => (
                <tr>
                  <For each={hg().headers}>
                    {(header, headerIndex) => {
                      const col = () => props.columns.find((c) => c.id === header.column.id);
                      const isLast = () => headerIndex() === hg().headers.length - 1;
                      const toggleSort = header.column.getToggleSortingHandler();
                      return (
                        <th
                          class={col()?.kind === "number" ? "num" : ""}
                          aria-sort={header.column.getIsSorted() ? (header.column.getIsSorted() === "asc" ? "ascending" : "descending") : undefined}
                          classList={{ frozen: offsets().has(header.column.id) }}
                          style={{ width: isLast() ? "auto" : `${header.getSize()}px`, left: offsets().get(header.column.id) }}
                          title={props.onExport ? "Shift-click or Shift+Enter to add a sort" : undefined}
                          tabIndex={0}
                          onClick={toggleSort}
                          onKeyDown={(e) => {
                            if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
                            e.preventDefault();
                            toggleSort?.(e);
                          }}
                        >
                          {header.column.columnDef.header as string}
                          <Show when={header.column.getIsSorted()}>
                            <span class="sort">{header.column.getIsSorted() === "asc" ? "↑" : "↓"}
                              {table.getState().sorting.length > 1 && header.column.getSortIndex() + 1}</span>
                          </Show>
                          <span
                            class="col-resize"
                            title="Drag to change the width. Double-click to reset it."
                            onMouseDown={(e) => { e.stopPropagation(); header.getResizeHandler()(e); }}
                            onClick={(e) => e.stopPropagation()}
                            onDblClick={() => header.column.resetSize()}
                          />
                        </th>
                      );
                    }}
                  </For>
                  <Show when={!props.hideChooser}>
                    <th class="th-chooser">
                      <ColumnsButton table={() => table as never} popupClass="chooser-popup" />
                    </th>
                  </Show>
                </tr>
              )}
            </Index>
          </thead>
          <tbody>
            <Show when={spaceAbove() > 0}><tr class="row-space" style={{ height: `${spaceAbove()}px` }} /></Show>
            <For each={displayed()}>
              {(row, rowIndex) => (
                <tr
                  data-row={row.id}
                  aria-selected={props.onSelect || selection.isOn() ? isSelected(row.id) : undefined}
                  class={`row ${isSelected(row.id) ? "selected" : ""}`}
                  onClick={(e) => (selection.isOn() ? selection.click(e, row.id) : props.onSelect?.(row.original))}
                  onDblClick={() => props.onOpen?.(row.original)}
                  onContextMenu={(e) => rowContextMenu(e, row)}
                  draggable={props.onRowDragStart !== undefined}
                  onDragStart={(e) => props.onRowDragStart?.(row.original, e)}
                >
                  <For each={row.getVisibleCells()}>
                    {(cell, columnIndex) => {
                      const col = () => props.columns.find((c) => c.id === cell.column.id)!;
                      return <Cell col={col()} row={row.original} offset={offsets().get(cell.column.id)}
                        marked={!!props.selectionSummary && marked(rowIndex(), columnIndex())}
                        span={!props.hideChooser && columnIndex() === visibleCols().length - 1 ? 2 : undefined} />;
                    }}
                  </For>
                </tr>
              )}
            </For>
            <Show when={spaceBelow() > 0}><tr class="row-space" style={{ height: `${spaceBelow()}px` }} /></Show>
          </tbody>
        </table>
        <Show when={range()}>
          <div class="range-status">
            <span>{props.selectionSummary?.(cells())}</span>
            <button onClick={copyRange}>Copy selection</button>
            {props.selectionActions?.(selectedColumns().map(c => c.header), cells())}
            <button onClick={() => setRange(undefined)}>Clear selection</button>
          </div>
        </Show>
        <Show when={!props.loading && flatRows().length === 0 && !props.error}>
          <div class="empty-state">{props.emptyText ?? "No data"}</div>
        </Show>
      </div>
      <Show when={props.pageSize}>
        <div class="result-paging">
          <span>{props.loading ? "Preparing rows..." : `${ordered().length} rows`}</span>
          <Show when={pages() > 1}>
            <button disabled={!page()} onClick={() => setPage(page() - 1)}>Previous</button>
            <span>{page() + 1} / {pages()}</span>
            <input class="result-page" aria-label="Go to page" type="number" min="1" max={pages()} value={page() + 1}
              onChange={e => {
                const value = e.currentTarget.valueAsNumber;
                if (Number.isInteger(value) && value >= 1 && value <= pages()) setPage(value - 1);
                e.currentTarget.value = String(page() + 1);
              }} />
            <button disabled={page() + 1 >= pages()} onClick={() => setPage(page() + 1)}>Next</button>
          </Show>
          <Show when={props.onExport}>
            <Show when={visibleCols().length > 1}>
              <select aria-label="Freeze columns" value={Math.min(freeze(), limit())}
                onChange={e => setFreeze(Number(e.currentTarget.value))}>
                <option value="0">Freeze columns</option>
                <For each={visibleCols().slice(0, -1)}>{(col, index) =>
                  <option value={index() + 1} selected={index() + 1 === Math.min(freeze(), limit())} disabled={index() >= limit()}>Through {col.header}</option>
                }</For>
              </select>
            </Show>
            <Show when={props.onCopyJson}>
              <button disabled={!flatRows().length || !visibleCols().length}
                onClick={() => props.onCopyJson?.(exportRows(), visibleCols())}>Copy JSON</button>
            </Show>
            <button disabled={!flatRows().length || !visibleCols().length}
              onClick={() => exportAll(visibleCols())}>Export CSV</button>
          </Show>
        </div>
      </Show>
    </>
  );
}
