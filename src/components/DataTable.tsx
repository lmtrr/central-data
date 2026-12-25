import { createEffect, createMemo, createSignal, For, Index, on, onCleanup, onMount, Show, type Component, type JSX } from "solid-js";
import { Dynamic } from "solid-js/web";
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
import { counted, formatBytes, formatDuration, formatExactDuration, formatTime, formatUsage, statusLabel, type StatusTone } from "../format";
import Meter from "./Meter";
import { StatusLabel } from "./StatusIcon";
import { createRightEdge } from "./rightEdge";
import { createRowSelection, type RowSelectionProps } from "./rowSelection";
import { compareSortKeys, sortKey, sortRows, type SortKey } from "../sortOrder";
import { setSetting, setting } from "../store";
import { ColumnsButton, registerTable, unregisterTable } from "./ColumnsChooser";
import { copyOrReport } from "../clipboard";
import { openContextMenu } from "../contextmenu";
import { openLink } from "../links";
import type { MenuItem } from "./PopupMenu";
import { trackLoading } from "../status";
import { exportCsv } from "../csv";

const SCROLL_SPACE = 160;
// The same value as the width of .th-chooser in styles.css.
const CHOOSER_WIDTH = 28;
// A default width outside this range moves the limit, so the column can always have its default width.
const FLEXIBLE_MIN_WIDTH = 160;
const FLEXIBLE_MAX_WIDTH = 560;
// A longer table keeps only the rows near the visible part in the page.
const VIRTUAL_MIN_ROWS = 200;
const VIRTUAL_OVERSCAN = 15;
// The same value as --table-row-h in styles.css.
const ROW_HEIGHT = 26;
const HEADER_HEIGHT = ROW_HEIGHT;
const CELL_ICON_SIZE = 14;
// A filter must find what the user sees. The raw value of these kinds is a different number.
const FORMATTED: ReadonlySet<CellKind> = new Set(["date", "duration", "bytes"]);
const RIGHT_ALIGNED: ReadonlySet<CellKind | undefined> = new Set(["number", "count", "bytes", "duration"]);
const PERCENT_TOTAL = 100;
const SKELETON_ROWS = 6;
// Different widths make the bars look like text.
const SKELETON_WIDTHS = ["72%", "48%", "60%", "36%", "54%"];

type CellKind =
  | "text" | "number" | "count" | "date" | "duration" | "bytes" | "status" | "progress" | "usage" | "link";

export interface Col<T> {
  id: string;
  header: string;
  accessor: (row: T) => unknown;
  /** The value for the sort when the text of the accessor has a different order. */
  sortValue?: (row: T) => unknown;
  kind?: CellKind;
  /** Without a total, the progress is a percentage. */
  progressTotal?: (row: T) => number;
  /** The numbers for the meter of a usage cell. The accessor gives the text, and a sort uses the used part. */
  usage?: (row: T) => { used?: number | null; total?: number | null };
  /** A full meter is normal, so it has no warning color. */
  neutral?: boolean;
  /** The address that a click on the text of a link cell opens in the browser. */
  href?: (row: T) => string | null | undefined;
  /** The tone of a status that has a special meaning in one service. */
  tone?: (row: T) => StatusTone | undefined;
  /** The icon before the text. A sort, a filter, a copy and an export use only the text. */
  icon?: (row: T) => Component<{ size?: number }>;
  width?: number;
  /** The column takes the free space of the table until the user sets its width. Use it for one column of a table. */
  flexible?: boolean;
  /** The cell shows only the start of a longer text. A copy has the complete text. */
  maxChars?: number;
  defaultHidden?: boolean;
}

export function usageColumn<T>(
  id: string, header: string, width: number, usage: NonNullable<Col<T>["usage"]>, format?: (value: number) => string,
): Col<T> {
  const accessor = (row: T) => {
    const { used, total } = usage(row);
    return formatUsage(used, total, format);
  };
  return { id, header, width, kind: "usage", usage, accessor };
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
  /** The text when the filter hides all rows. */
  noMatchText?: string;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  selectedKey?: string | null;
  onSelect?: (row: T) => void;
  /** Runs on a double-click, and on Enter for the selected row. */
  onOpen?: (row: T) => void;
  /** Command and the up arrow, as in Finder. */
  onParent?: () => void;
  rowMenu?: (row: T) => MenuItem[];
  /** The menu of a selection with more than one row. The rows are in the displayed order. */
  rowsMenu?: (rows: T[]) => MenuItem[];
  onRowDragStart?: (row: T, event: DragEvent) => void;
  filter?: string;
  hideChooser?: boolean;
  initialSorting?: SortingState;
}

/** A delete command comes last, so it is never the first item under the pointer. */
function withRowCommands(copyItems: MenuItem[], commands: MenuItem[]): MenuItem[] {
  const groups: MenuItem[][] = [[]];
  for (const item of commands) {
    if (item.separator) groups.push([]);
    else if (!item.danger) groups.at(-1)!.push(item);
  }
  return [...groups, copyItems, commands.filter((item) => item.danger)]
    .filter((group) => group.length)
    .flatMap((group, i) => (i > 0 ? [{ label: "", separator: true }, ...group] : group));
}

function columnWidth<T>(c: Col<T>): number {
  return c.kind === "status" ? Math.max(c.width ?? 140, 120) : c.width ?? 140;
}

function flexibleWidth(ownWidth: number, freeSpace: number): number {
  const min = Math.min(ownWidth, FLEXIBLE_MIN_WIDTH);
  const max = Math.max(ownWidth, FLEXIBLE_MAX_WIDTH);
  return Math.min(Math.max(Math.floor(freeSpace), min), max);
}

const countText = (raw: unknown) => (typeof raw === "number" ? raw.toLocaleString() : String(raw ?? "—"));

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

/** The texts that a filter searches. A user can also paste the plain value of a status or a count. */
function filterTexts(kind: CellKind, raw: unknown): string[] {
  if (raw == null || typeof raw === "object") return [];
  if (FORMATTED.has(kind)) return [cellText(kind, raw)];
  const plain = String(raw);
  if (kind === "status") return [plain, statusLabel(plain)];
  if (kind === "count") return [plain, countText(raw)];
  return [plain];
}

/** The text for a copy or an export. The table shows a shorter form of a long duration. */
function exactText(kind: CellKind, raw: unknown): string {
  const isDuration = kind === "duration" && raw != null && typeof raw !== "object";
  return isDuration ? formatExactDuration(Number(raw)) : cellText(kind, raw);
}

function sortValue<T>(col: Col<T>, row: T): unknown {
  if (col.sortValue) return col.sortValue(row);
  return col.usage ? col.usage(row).used : col.accessor(row);
}

const cellSortKey = <T,>(col: Col<T>, row: T) => sortKey(String(sortValue(col, row) ?? ""));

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
    if (typeof v === "object") return JSON.stringify(v);
    return kind() === "duration" ? exactText("duration", v) : String(v);
  };
  return (
    <td class={RIGHT_ALIGNED.has(kind()) ? "num" : ""} title={title()} colSpan={props.span}
      classList={{ frozen: props.offset !== undefined, marked: props.marked }} style={{ left: props.offset }}>
      <Show when={props.col.icon?.(props.row)}>
        {(icon) => <span class="cell-icon"><Dynamic component={icon()} size={CELL_ICON_SIZE} /></span>}
      </Show>
      {renderCell(kind(), raw(), props)}
    </td>
  );
}

function renderCell<T>(kind: CellKind, raw: unknown, props: { col: Col<T>; row: T }): JSX.Element {
  switch (kind) {
    case "status":
      if (raw == null) return <>—</>;
      return <StatusLabel status={String(raw)} tone={props.col.tone?.(props.row)} />;
    case "progress": {
      if (raw == null) return <>—</>;
      const done = Number(raw);
      const total = props.col.progressTotal?.(props.row) ?? PERCENT_TOTAL;
      const pct = total > 0 ? Math.min(100, (done / total) * 100) : 0;
      return (
        <span class="progress-cell">
          {props.col.progressTotal ? `${done}/${total}` : `${done} %`}
          <span class="progress-bar"><span class="fill" style={{ width: `${pct}%` }} /></span>
        </span>
      );
    }
    case "usage": {
      const text = cellText(kind, raw);
      const { used, total } = props.col.usage?.(props.row) ?? {};
      if (used == null || !total) return <>{text}</>;
      return (
        <span class="usage-cell">
          <Meter label={props.col.header} text={text} used={used} total={total} neutral={props.col.neutral} />
          {text}
        </span>
      );
    }
    case "link": {
      const url = props.col.href?.(props.row);
      return <span class="link" onClick={() => { if (url) void openLink(url); }}>{cellText(kind, raw)}</span>;
    }
    // A copy and an export keep the plain digits.
    case "count":
      return <>{countText(raw)}</>;
    default:
      return <>{cellText(kind, raw)}</>;
  }
}

function SkeletonRows(props: { columns: number; hasChooser: boolean }) {
  const cells = () => Array.from({ length: Math.max(props.columns, 1) });
  return (
    <For each={Array.from({ length: SKELETON_ROWS })}>
      {(_row, row) => (
        <tr class="skeleton" aria-hidden="true">
          <For each={cells()}>
            {(_cell, column) => (
              <td colSpan={props.hasChooser && column() === cells().length - 1 ? 2 : undefined}>
                <span class="skeleton-bar" style={{ width: SKELETON_WIDTHS[(row() + column()) % SKELETON_WIDTHS.length] }} />
              </td>
            )}
          </For>
        </tr>
      )}
    </For>
  );
}

export default function DataTable<T>(props: DataTableProps<T>) {
  const visibilityKey = () => `columns:${props.tableKey}`;
  const initialVisibility = (): VisibilityState => {
    const hidden = props.columns.filter((c) => c.defaultHidden).map((c) => [c.id, false]);
    return { ...Object.fromEntries(hidden), ...setting<VisibilityState>(visibilityKey(), {}) };
  };
  const [visibility, setVisibility] = createSignal<VisibilityState>(initialVisibility());
  const widthsKey = () => `widths:${props.tableKey}`;
  const [widths, setWidths] = createSignal(setting<ColumnSizingState>(widthsKey(), {}));
  let wrap: HTMLDivElement | undefined;
  trackLoading(() => props.loading);
  const rightEdge = createRightEdge(() => wrap);
  const visibleCols = createMemo(() => props.columns.filter((c) => visibility()[c.id] !== false));
  const [viewport, setViewport] = createSignal(Infinity);
  const chooserWidth = () => (props.hideChooser ? 0 : CHOOSER_WIDTH);
  const flexibleCol = createMemo(() => visibleCols().find((c) => c.flexible && widths()[c.id] === undefined));
  const flexedWidth = createMemo(() => {
    const flexible = flexibleCol();
    if (!flexible || viewport() === Infinity) return;
    // With the widths that the user set, a drag of a different column would also change this one, and the edge would not
    // follow the mouse.
    const others = visibleCols().filter((c) => c !== flexible).reduce((sum, c) => sum + columnWidth(c), 0);
    return flexibleWidth(columnWidth(flexible), viewport() - others - chooserWidth());
  });
  const columnSizing = createMemo<ColumnSizingState>(() => {
    const flexible = flexibleCol();
    const width = flexedWidth();
    return flexible && width !== undefined ? { [flexible.id]: width, ...widths() } : widths();
  });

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
        sortDescFirst: c.kind === "usage" || undefined,
      };
    }),
  );

  const visibleData = createMemo(() => {
    const q = (props.filter ?? "").trim().toLowerCase();
    if (!q) return props.data;
    return props.data.filter((r) =>
      props.columns.some((c) => filterTexts(c.kind ?? "text", c.accessor(r)).some((text) => text.toLowerCase().includes(q))),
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
    return sortRows(rows, sorting().flatMap(sort => {
      const col = props.columns.find(c => c.id === sort.id);
      return col ? [{ key: (row: T) => cellSortKey(col, row), descending: sort.desc }] : [];
    }));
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
      get columnSizing() { return columnSizing(); },
    },
    onColumnSizingChange: (updater) => {
      const next = typeof updater === "function" ? updater(widths()) : updater;
      const flexible = flexibleCol();
      // A click on the edge without a movement also comes here. The user did not set a width.
      if (flexible && next[flexible.id] === flexedWidth()) return;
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
  const isFirstLoad = () => !!props.loading && !props.error && props.data.length === 0 && flatRows().length === 0;
  const emptyText = () => {
    if (props.filter?.trim() && props.data.length > 0) return props.noMatchText ?? "No rows match the filter";
    return props.emptyText ?? "No data";
  };
  const selection = createRowSelection(props, () => flatRows().map((r) => r.id));
  const pages = () => props.pageSize ? Math.ceil(ordered().length / props.pageSize) : 1;
  const isLong = createMemo(() => !props.pageSize && flatRows().length > VIRTUAL_MIN_ROWS);
  const virtualizer = createMemo(() => isLong() ? createVirtualizer<HTMLDivElement, HTMLTableRowElement>({
    get count() { return flatRows().length; },
    getScrollElement: () => wrap ?? null,
    estimateSize: () => ROW_HEIGHT,
    overscan: VIRTUAL_OVERSCAN,
    // The rows start below the header, but the virtualizer does not know the header.
    scrollPaddingEnd: HEADER_HEIGHT,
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

  const tsv = (rows: T[]) => rows
    .map((row) => tsvLine(visibleCols().map((c) => exactText(c.kind ?? "text", c.accessor(row)))))
    .join("\n");

  function copySelected(e: KeyboardEvent) {
    // The webview copies the text that the user selected.
    if (window.getSelection()?.isCollapsed === false) return;
    const rows = flatRows().filter((row) => isSelected(row.id)).map((row) => row.original);
    if (rows.length === 0) return;
    e.preventDefault();
    copyOrReport(tsv(rows));
  }

  /** The row from which the arrow keys move. */
  const currentKey = () => (selection.isOn() ? selection.last() : props.selectedKey);
  const isSelected = (id: string) => (selection.isOn() ? selection.has(id) : props.selectedKey === id);

  const canSelectRows = () => selection.isOn() || props.onSelect !== undefined;

  function selectRow(row: Row<T>) {
    if (selection.isOn()) selection.selectOne(row.id);
    else props.onSelect?.(row.original);
  }

  function rowSteps(count: number): Record<string, number> {
    const page = Math.max(Math.floor(((wrap?.clientHeight ?? 0) - HEADER_HEIGHT) / ROW_HEIGHT), 1);
    return { ArrowUp: -1, ArrowDown: 1, PageUp: -page, PageDown: page, Home: -count, End: count + 1 };
  }

  function onKeyDown(e: KeyboardEvent) {
    if (props.selectionSummary) {
      if (e.target === e.currentTarget) rangeKey(e);
      return;
    }
    if (e.target === e.currentTarget && selection.handleKey(e)) return;
    if (e.metaKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "c") return copySelected(e);
    if (props.onParent && e.metaKey && !e.shiftKey && !e.altKey && e.key === "ArrowUp") {
      e.preventDefault();
      props.onParent();
      return;
    }
    const rows = flatRows();
    if (e.key === "Enter" && e.target === e.currentTarget) {
      const key = selection.isOn() ? selection.only() : props.selectedKey;
      const row = rows.find((r) => r.id === key);
      if (row) props.onOpen?.(row.original);
      return;
    }
    const step = rowSteps(rows.length)[e.key];
    if (step === undefined) return;
    if (rows.length === 0 || !canSelectRows()) return;
    e.preventDefault();
    const index = rows.findIndex((r) => r.id === currentKey());
    const next = Math.min(Math.max(index + step, 0), rows.length - 1);
    if (selection.isOn() && e.shiftKey) return selection.extendTo(rows[next].id);
    selectRow(rows[next]);
  }

  function showRow(index: number, id: string) {
    const long = virtualizer();
    if (long) return long.scrollToIndex(index);
    const el = Array.from(wrap?.querySelectorAll<HTMLElement>("tr[data-row]") ?? []).find((r) => r.dataset.row === id);
    if (el) scrollVertically(wrap!, el);
  }

  /** A pane that opens makes the table lower. A row that the user saw before must stay visible. */
  function keepRowVisible(heightBefore: number) {
    const key = currentKey();
    const index = key == null ? -1 : flatRows().findIndex((r) => r.id === key);
    if (key == null || index < 0) return;
    const top = index * ROW_HEIGHT;
    const bottom = HEADER_HEIGHT + top + ROW_HEIGHT;
    const { scrollTop } = wrap!;
    if (top < scrollTop || bottom > scrollTop + heightBefore) return;
    // The virtualizer reads its new size in the same step, so the scroll must come after it.
    requestAnimationFrame(() => showRow(index, key));
  }

  onMount(() => {
    if (!wrap || typeof ResizeObserver === "undefined") return;
    const element = wrap;
    let height = element.clientHeight;
    const observer = new ResizeObserver(() => {
      const before = height;
      height = element.clientHeight;
      // A hidden tab has no height.
      if (height > 0 && height < before) keepRowVisible(before);
    });
    observer.observe(element);
    onCleanup(() => observer.disconnect());
  });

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
    copyOrReport(cells().map(tsvLine).join("\n"));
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
  onMount(() => {
    if (!wrap || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      // A hidden tab has no width.
      if (entry.contentRect.width > 0) setViewport(entry.contentRect.width);
    });
    observer.observe(wrap);
    onCleanup(() => observer.disconnect());
  });
  const minWidth = () => visibleCols().reduce((sum, c) => sum + table.getColumn(c.id)!.getSize(), chooserWidth());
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
      accessor: (row: T) => c.accessor(row) == null ? "" : exactText(c.kind ?? "text", c.accessor(row)),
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
    const copiesRowsByKey = !props.selectionSummary && canSelectRows();
    const items: MenuItem[] = [];
    if (cellIndex >= 0 && cellIndex < cols.length) {
      const col = cols[cellIndex];
      items.push({
        label: `Copy "${col.header}"`,
        onClick: () => copyOrReport(exactText(col.kind ?? "text", col.accessor(row))),
      });
    }
    items.push(
      { label: "Copy Row", accelerator: copiesRowsByKey ? "CmdOrCtrl+C" : undefined, onClick: () => copyOrReport(tsv([row])) },
      {
        label: "Copy All Rows",
        onClick: () => copyOrReport(`${tsvLine(cols.map((c) => c.header))}\n${tsv(exportRows())}`),
      },
      { label: "Export All Rows as CSV…", onClick: () => exportAll(cols) },
    );
    openContextMenu(e, withRowCommands(items, props.rowMenu?.(row) ?? []));
  }

  return (
    <>
      <div class="table-wrap" classList={{ "more-right": rightEdge.hasMore() }} aria-busy={props.loading ? true : undefined} ref={wrap}>
        <Show when={rightEdge.hasMore()}>
          <div class="right-edge" aria-hidden="true"><div style={{ height: `${rightEdge.height()}px` }} /></div>
        </Show>
        <Show when={isFirstLoad()}><span class="visually-hidden">Loading…</span></Show>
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
          style={{ "min-width": `${minWidth()}px` }}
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
                          class={RIGHT_ALIGNED.has(col()?.kind) ? "num" : ""}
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
                  <Show when={!props.hideChooser && props.columns.length > 0}>
                    <th class="th-chooser">
                      <ColumnsButton table={() => table as never} popupClass="chooser-popup" />
                    </th>
                  </Show>
                </tr>
              )}
            </Index>
          </thead>
          <tbody>
            <Show when={isFirstLoad()}><SkeletonRows columns={visibleCols().length} hasChooser={!props.hideChooser} /></Show>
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
          <div class="empty-state">{emptyText()}</div>
        </Show>
      </div>
      <Show when={props.pageSize}>
        <div class="result-paging">
          <span>{props.loading ? "Preparing rows…" : counted(ordered().length, "row")}</span>
          <Show when={pages() > 1}>
            <button disabled={!page()} onClick={() => setPage(page() - 1)}>Previous</button>
            <span>Page</span>
            <input class="result-page" aria-label="Go to page" type="number" min="1" max={pages()} value={page() + 1}
              onChange={e => {
                const value = e.currentTarget.valueAsNumber;
                if (Number.isInteger(value) && value >= 1 && value <= pages()) setPage(value - 1);
                e.currentTarget.value = String(page() + 1);
              }} />
            <span>of {pages().toLocaleString()}</span>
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
