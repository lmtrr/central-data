import { createEffect, createMemo, createSignal, For, Index, on, onCleanup, onMount, Show, type JSX } from "solid-js";
import {
  createSolidTable, getCoreRowModel, getSortedRowModel, type ColumnDef, type Header, type Row, type SortingState,
} from "@tanstack/solid-table";
import { copyOrReport } from "../clipboard";
import { openContextMenu } from "../contextmenu";
import { exportCsv } from "../csv";
import { compareSortKeys, sortRows, type SortKey } from "../sortOrder";
import { trackLoading } from "../status";
import { ColumnsButton, registerTable, unregisterTable } from "./ColumnsChooser";
import type { MenuItem } from "./PopupMenu";
import { createRightEdge } from "./rightEdge";
import { createRowSelection, type RowSelectionProps } from "./rowSelection";
import { Cell, SkeletonRows } from "./table/Cell";
import { createCellRange } from "./table/cellRange";
import { createColumnLayout } from "./table/columnLayout";
import {
  cellCopyText, cellSortKey, columnWidth, filterTexts, isRightAligned, rowsAsTsv, tsvLine, type Col, type RowSource,
} from "./table/columns";
import { createFrozenColumns } from "./table/frozenColumns";
import { createRowScroll } from "./table/rowScroll";
import TablePages from "./table/TablePages";

export { usageColumn } from "./table/columns";
export type { Col, RowSource } from "./table/columns";

// The same value as the width of .th-chooser in styles.css.
const CHOOSER_WIDTH = 28;

interface DataTableProps<T> extends RowSelectionProps {
  tableKey: string;
  data: T[];
  columns: Col<T>[];
  rowKey: (row: T, index: number) => string;
  /** The table shows pages with this number of rows. */
  pageSize?: number;
  /** The sorted and filtered rows of a large result, which a worker makes. */
  indexRows?: RowSource<T>;
  onSort?: (sort: SortingState) => void;
  onExport?: (rows: RowSource<T>, columns: Col<T>[]) => void;
  onCopyJson?: (rows: T[], columns: Col<T>[]) => void;
  /** Makes the selection of a range of cells possible. */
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

/** Sorts a page of rows. A sort compares each row many times, so it keeps the key of a row. */
function sortingFn<T>(col: Col<T>) {
  const keys = new WeakMap<Row<T>, SortKey>();
  const keyOf = (row: Row<T>) => {
    const known = keys.get(row);
    if (known) return known;
    const key = cellSortKey(col, row.original);
    keys.set(row, key);
    return key;
  };
  return (a: Row<T>, b: Row<T>) => compareSortKeys(keyOf(a), keyOf(b));
}

export default function DataTable<T>(props: DataTableProps<T>) {
  let wrap: HTMLDivElement | undefined;
  trackLoading(() => props.loading);
  const rightEdge = createRightEdge(() => wrap);
  const [viewport, setViewport] = createSignal(Infinity);
  const chooserWidth = () => (props.hideChooser ? 0 : CHOOSER_WIDTH);
  const layout = createColumnLayout<T>({
    tableKey: () => props.tableKey, columns: () => props.columns, viewport, reserved: chooserWidth,
  });
  const visibleCols = layout.visible;

  const columnDefs = createMemo<ColumnDef<T>[]>(() => props.columns.map((c) => ({
    id: c.id,
    header: c.header,
    accessorFn: c.accessor,
    size: columnWidth(c),
    sortingFn: sortingFn(c),
    sortUndefined: false,
    sortDescFirst: c.kind === "usage" || undefined,
  })));

  const visibleData = createMemo(() => {
    const query = (props.filter ?? "").trim().toLowerCase();
    if (!query) return props.data;
    const hasQuery = (col: Col<T>, row: T) =>
      filterTexts(col.kind ?? "text", col.accessor(row)).some((text) => text.toLowerCase().includes(query));
    return props.data.filter((row) => props.columns.some((col) => hasQuery(col, row)));
  });

  const [page, setPage] = createSignal(0);
  const [sorting, setSorting] = createSignal<SortingState>(props.initialSorting ?? []);
  createEffect(() => props.onSort?.(sorting()));
  // Build TanStack row objects only for the visible page. Exports use the full sorted result.
  const ordered = createMemo(() => {
    if (props.indexRows) return props.indexRows;
    const rows = visibleData();
    if (!props.pageSize || !sorting().length) return rows;
    return sortRows(rows, sorting().flatMap((sort) => {
      const col = props.columns.find((c) => c.id === sort.id);
      return col ? [{ key: (row: T) => cellSortKey(col, row), descending: sort.desc }] : [];
    }));
  });
  const windowRows = createMemo(() => {
    const size = props.pageSize;
    return size ? ordered().slice(page() * size, (page() + 1) * size) : visibleData();
  });
  const pages = () => (props.pageSize ? Math.ceil(ordered().length / props.pageSize) : 1);
  if (props.pageSize) createEffect(on(ordered, () => setPage(0)));

  const table = createSolidTable<T>({
    get data() { return windowRows(); },
    get columns() { return columnDefs(); },
    getRowId: (row, index) => props.rowKey(row, index),
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    manualSorting: !!props.pageSize,
    onSortingChange: (updater) => setSorting(updater),
    state: {
      get columnVisibility() { return layout.visibility(); },
      get sorting() { return sorting(); },
      get columnSizing() { return layout.sizing(); },
    },
    onColumnSizingChange: layout.resize,
    onColumnVisibilityChange: layout.changeVisibility,
    columnResizeMode: "onChange",
    enableColumnResizing: true,
  });
  registerTable(props.tableKey, table as never);
  onCleanup(() => unregisterTable(props.tableKey));

  const flatRows = () => table.getRowModel().rows;
  const exportRows = () => {
    if (!props.pageSize) return flatRows().map((r) => r.original);
    const data = ordered();
    return Array.isArray(data) ? data : data.slice();
  };
  const isFirstLoad = () => !!props.loading && !props.error && props.data.length === 0 && flatRows().length === 0;
  const emptyText = () => {
    if (props.filter?.trim() && props.data.length > 0) return props.noMatchText ?? "No rows match the filter";
    return props.emptyText ?? "No data";
  };

  const selection = createRowSelection(props, () => flatRows().map((r) => r.id));
  // The compiler makes a memo in a conditional prop. A read in an event handler would make one more each time.
  const selectedKey = createMemo(() => props.selectedKey);
  /** The row from which the arrow keys move. */
  const currentKey = () => (selection.isOn() ? selection.last() : selectedKey());
  const isSelected = (id: string) => (selection.isOn() ? selection.has(id) : selectedKey() === id);
  const canSelectRows = () => selection.isOn() || props.onSelect !== undefined;

  function selectRow(row: Row<T>) {
    if (selection.isOn()) selection.selectOne(row.id);
    else props.onSelect?.(row.original);
  }

  const scroll = createRowScroll<T>({ element: () => wrap, rows: flatRows, hasPages: !!props.pageSize, currentKey });
  const range = props.selectionSummary ? createCellRange<T>({ rows: scroll.displayed, columns: visibleCols }) : undefined;

  onMount(() => {
    if (!wrap || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      // A hidden tab has no width.
      if (entry.contentRect.width > 0) setViewport(entry.contentRect.width);
    });
    observer.observe(wrap);
    onCleanup(() => observer.disconnect());
  });
  const widthOf = (id: string) => table.getColumn(id)!.getSize();
  const minWidth = () => visibleCols().reduce((sum, c) => sum + widthOf(c.id), chooserWidth());
  const frozen = createFrozenColumns({ viewport, columns: visibleCols, width: widthOf });

  function copySelected(e: KeyboardEvent) {
    // The webview copies the text that the user selected.
    if (window.getSelection()?.isCollapsed === false) return;
    const rows = flatRows().filter((row) => isSelected(row.id)).map((row) => row.original);
    if (rows.length === 0) return;
    e.preventDefault();
    copyOrReport(rowsAsTsv(rows, visibleCols()));
  }

  function openSelected() {
    const key = selection.isOn() ? selection.only() : selectedKey();
    const row = flatRows().find((r) => r.id === key);
    if (row) props.onOpen?.(row.original);
  }

  function rowSteps(count: number): Partial<Record<string, number>> {
    const pageSize = scroll.rowsPerPage();
    return { ArrowUp: -1, ArrowDown: 1, PageUp: -pageSize, PageDown: pageSize, Home: -count, End: count + 1 };
  }

  function moveSelection(e: KeyboardEvent) {
    const rows = flatRows();
    const step = rowSteps(rows.length)[e.key];
    if (step === undefined || rows.length === 0 || !canSelectRows()) return;
    e.preventDefault();
    const index = rows.findIndex((r) => r.id === currentKey());
    const next = Math.min(Math.max(index + step, 0), rows.length - 1);
    if (selection.isOn() && e.shiftKey) return selection.extendTo(rows[next].id);
    selectRow(rows[next]);
  }

  function onKeyDown(e: KeyboardEvent & { currentTarget: HTMLTableElement }) {
    const isOnTable = e.target === e.currentTarget;
    if (range) return isOnTable ? range.onKeyDown(e) : undefined;
    if (isOnTable && selection.handleKey(e)) return;
    const isCommand = e.metaKey && !e.shiftKey && !e.altKey;
    if (isCommand && e.key.toLowerCase() === "c") return copySelected(e);
    if (isCommand && e.key === "ArrowUp" && props.onParent) {
      e.preventDefault();
      return props.onParent();
    }
    if (isOnTable && e.key === "Enter") return openSelected();
    moveSelection(e);
  }

  function onMouseDown(e: MouseEvent & { currentTarget: HTMLTableElement }) {
    if (range) return range.onMouseDown(e);
    const extendsSelection = selection.isOn() && e.shiftKey && e.button === 0 && (e.target as HTMLElement).closest("td");
    if (!extendsSelection) return;
    // The browser would select the text between the two clicks.
    e.preventDefault();
    e.currentTarget.focus({ preventScroll: true });
  }

  function exportAll(cols: Col<T>[]) {
    if (props.onExport) return props.onExport(props.pageSize ? ordered() : exportRows(), cols);
    void exportCsv(exportRows(), cols.map((c) => ({
      header: c.header,
      accessor: (row: T) => (c.accessor(row) == null ? "" : cellCopyText(c, row)),
    })));
  }

  function copyItems(row: T, col: Col<T> | undefined): MenuItem[] {
    const cols = visibleCols();
    const copiesRowsByKey = !range && canSelectRows();
    return [
      ...(col ? [{ label: `Copy "${col.header}"`, onClick: () => copyOrReport(cellCopyText(col, row)) }] : []),
      { label: "Copy Row", accelerator: copiesRowsByKey ? "CmdOrCtrl+C" : undefined, onClick: () => copyOrReport(rowsAsTsv([row], cols)) },
      {
        label: "Copy All Rows",
        onClick: () => copyOrReport(`${tsvLine(cols.map((c) => c.header))}\n${rowsAsTsv(exportRows(), cols)}`),
      },
      { label: "Export All Rows as CSV…", onClick: () => exportAll(cols) },
    ];
  }

  function rowContextMenu(e: MouseEvent, tableRow: Row<T>) {
    if (props.rowsMenu && selection.isSeveral() && selection.has(tableRow.id)) {
      const rows = flatRows().filter((r) => selection.has(r.id)).map((r) => r.original);
      return openContextMenu(e, props.rowsMenu(rows));
    }
    selectRow(tableRow);
    const row = tableRow.original;
    const td = (e.target as HTMLElement).closest("td");
    const col = td ? visibleCols()[td.cellIndex] : undefined;
    openContextMenu(e, withRowCommands(copyItems(row, col), props.rowMenu?.(row) ?? []));
  }

  function HeaderCell(cell: { header: Header<T, unknown>; isLast: boolean }) {
    const column = cell.header.column;
    const col = () => props.columns.find((c) => c.id === column.id);
    const toggleSort = column.getToggleSortingHandler();
    const direction = () => column.getIsSorted();
    return (
      <th
        class={isRightAligned(col()?.kind) ? "num" : ""}
        aria-sort={direction() ? (direction() === "asc" ? "ascending" : "descending") : undefined}
        classList={{ frozen: frozen.offset(column.id) !== undefined }}
        style={{ width: cell.isLast ? "auto" : `${cell.header.getSize()}px`, left: frozen.offset(column.id) }}
        title={props.onExport ? "Shift-click or Shift+Enter to add a sort" : undefined}
        tabIndex={0}
        onClick={toggleSort}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
          e.preventDefault();
          toggleSort?.(e);
        }}
      >
        {column.columnDef.header as string}
        <Show when={direction()}>
          <span class="sort">{direction() === "asc" ? "↑" : "↓"}
            {table.getState().sorting.length > 1 && column.getSortIndex() + 1}</span>
        </Show>
        <span
          class="col-resize"
          title="Drag to change the width. Double-click to reset it."
          onMouseDown={(e) => { e.stopPropagation(); cell.header.getResizeHandler()(e); }}
          onClick={(e) => e.stopPropagation()}
          onDblClick={() => column.resetSize()}
        />
      </th>
    );
  }

  function BodyRow(line: { row: Row<T>; index: number }) {
    const { row } = line;
    return (
      <tr
        data-row={row.id}
        aria-selected={canSelectRows() ? isSelected(row.id) : undefined}
        class={`row ${isSelected(row.id) ? "selected" : ""}`}
        onClick={(e) => (selection.isOn() ? selection.click(e, row.id) : props.onSelect?.(row.original))}
        onDblClick={() => props.onOpen?.(row.original)}
        onContextMenu={(e) => rowContextMenu(e, row)}
        draggable={props.onRowDragStart !== undefined}
        onDragStart={(e) => props.onRowDragStart?.(row.original, e)}
      >
        <For each={row.getVisibleCells()}>
          {(cell, columnIndex) => (
            <Cell
              col={props.columns.find((c) => c.id === cell.column.id)!}
              row={row.original}
              offset={frozen.offset(cell.column.id)}
              marked={range?.isMarked(line.index, columnIndex()) ?? false}
              span={!props.hideChooser && columnIndex() === visibleCols().length - 1 ? 2 : undefined}
            />
          )}
        </For>
      </tr>
    );
  }

  const Space = (space: { height: number }) => (
    <Show when={space.height > 0}><tr class="row-space" style={{ height: `${space.height}px` }} /></Show>
  );

  function ExportActions() {
    const isEmpty = () => !flatRows().length || !visibleCols().length;
    return (
      <>
        <Show when={visibleCols().length > 1}>
          <select aria-label="Freeze columns" value={frozen.count()} onChange={(e) => frozen.setCount(Number(e.currentTarget.value))}>
            <option value="0">Freeze columns</option>
            <For each={visibleCols().slice(0, -1)}>{(col, index) =>
              <option value={index() + 1} selected={index() + 1 === frozen.count()} disabled={index() >= frozen.limit()}>Through {col.header}</option>
            }</For>
          </select>
        </Show>
        <Show when={props.onCopyJson}>
          <button disabled={isEmpty()} onClick={() => props.onCopyJson?.(exportRows(), visibleCols())}>Copy JSON</button>
        </Show>
        <button disabled={isEmpty()} onClick={() => exportAll(visibleCols())}>Export CSV</button>
      </>
    );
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
          onMouseDown={onMouseDown}
          onMouseOver={(e) => range?.onMouseOver(e)}
          style={{ "min-width": `${minWidth()}px` }}
        >
          <thead>
            <Index each={table.getHeaderGroups()}>
              {(group) => (
                <tr>
                  <For each={group().headers}>
                    {(header, index) => <HeaderCell header={header} isLast={index() === group().headers.length - 1} />}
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
            <Space height={scroll.spaceAbove()} />
            <For each={scroll.displayed()}>{(row, index) => <BodyRow row={row} index={index()} />}</For>
            <Space height={scroll.spaceBelow()} />
          </tbody>
        </table>
        <Show when={range?.isActive() && range}>
          {(marked) => (
            <div class="range-status">
              <span>{props.selectionSummary?.(marked().cells())}</span>
              <button onClick={marked().copy}>Copy selection</button>
              {props.selectionActions?.(marked().columns().map((c) => c.header), marked().cells())}
              <button onClick={marked().clear}>Clear selection</button>
            </div>
          )}
        </Show>
        <Show when={!props.loading && flatRows().length === 0 && !props.error}>
          <div class="empty-state">{emptyText()}</div>
        </Show>
      </div>
      <Show when={props.pageSize}>
        <TablePages rowCount={ordered().length} page={page()} pages={pages()} loading={props.loading} onPage={setPage}>
          <Show when={props.onExport}><ExportActions /></Show>
        </TablePages>
      </Show>
    </>
  );
}
