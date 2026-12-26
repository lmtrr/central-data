import { createEffect, createMemo, createSignal, on } from "solid-js";
import type { SortingState } from "@tanstack/solid-table";
import { sortRows } from "../../sortOrder";
import { cellSortKey, filterTexts, type Col, type RowSource } from "./columns";

export interface TableRowsProps<T> {
  data: T[];
  columns: Col<T>[];
  /** The table shows pages with this number of rows. */
  pageSize?: number;
  /** The sorted and filtered rows of a large result, which a worker makes. */
  indexRows?: RowSource<T>;
  onSort?: (sort: SortingState) => void;
  filter?: string;
  initialSorting?: SortingState;
}

// macOS saves some names as letters and separate accents, but the keyboard gives them as one character.
const comparable = (text: string) => text.toLowerCase().normalize("NFC");

/** The rows of a table after the filter, and the order and the page that the user chose. */
export function createTableRows<T>(props: TableRowsProps<T>) {
  const filtered = createMemo(() => {
    const query = comparable((props.filter ?? "").trim());
    if (!query) return props.data;
    const hasQuery = (col: Col<T>, row: T) =>
      filterTexts(col.kind ?? "text", col.accessor(row)).some((text) => comparable(text).includes(query));
    return props.data.filter((row) => props.columns.some((col) => hasQuery(col, row)));
  });

  const [page, setPage] = createSignal(0);
  const [sorting, setSorting] = createSignal<SortingState>(props.initialSorting ?? []);
  createEffect(() => props.onSort?.(sorting()));
  // Build TanStack row objects only for the visible page. Exports use the full sorted result.
  const ordered = createMemo(() => {
    if (props.indexRows) return props.indexRows;
    const rows = filtered();
    if (!props.pageSize || !sorting().length) return rows;
    return sortRows(rows, sorting().flatMap((sort) => {
      const col = props.columns.find((c) => c.id === sort.id);
      return col ? [{ key: (row: T) => cellSortKey(col, row), descending: sort.desc }] : [];
    }));
  });
  const shown = createMemo(() => {
    const size = props.pageSize;
    return size ? ordered().slice(page() * size, (page() + 1) * size) : filtered();
  });
  const pages = () => (props.pageSize ? Math.ceil(ordered().length / props.pageSize) : 1);
  if (props.pageSize) createEffect(on(ordered, () => setPage(0)));

  return { shown, ordered, sorting, setSorting, page, setPage, pages };
}
