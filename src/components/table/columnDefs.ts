import type { ColumnDef, Row } from "@tanstack/solid-table";
import { compareSortKeys, type SortKey } from "../../sortOrder";
import { cellSortKey, columnWidth, type Col } from "./columns";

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

export const columnDef = <T,>(col: Col<T>): ColumnDef<T> => ({
  id: col.id,
  header: col.header,
  accessorFn: col.accessor,
  size: columnWidth(col),
  sortingFn: sortingFn(col),
  sortUndefined: false,
  sortDescFirst: col.kind === "usage" || undefined,
});
