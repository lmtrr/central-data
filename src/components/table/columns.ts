import type { Component } from "solid-js";
import { formatBytes, formatDuration, formatExactDuration, formatTime, formatUsage, statusLabel, type StatusTone } from "../../format";
import { sortKey } from "../../sortOrder";

// A default width outside this range moves the limit, so the column can always have its default width.
const FLEXIBLE_MIN_WIDTH = 160;
const FLEXIBLE_MAX_WIDTH = 560;
// A filter must find what the user sees. The raw value of these kinds is a different number.
const FORMATTED: ReadonlySet<CellKind> = new Set(["date", "duration", "bytes"]);
const RIGHT_ALIGNED: ReadonlySet<CellKind> = new Set(["number", "count", "bytes", "duration"]);
const DEFAULT_WIDTH = 140;
// The icon and the text of a status need this width.
const STATUS_MIN_WIDTH = 120;

export type CellKind =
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

/** Rows that can come from an index and not from an array. */
export type RowSource<T> = { length: number; slice(start?: number, end?: number): T[] };

export const isRightAligned = (kind: CellKind | undefined) => kind !== undefined && RIGHT_ALIGNED.has(kind);

export function columnWidth<T>(c: Col<T>): number {
  const width = c.width ?? DEFAULT_WIDTH;
  return c.kind === "status" ? Math.max(width, STATUS_MIN_WIDTH) : width;
}

export function flexibleWidth(ownWidth: number, freeSpace: number): number {
  const min = Math.min(ownWidth, FLEXIBLE_MIN_WIDTH);
  const max = Math.max(ownWidth, FLEXIBLE_MAX_WIDTH);
  return Math.min(Math.max(Math.floor(freeSpace), min), max);
}

export const countText = (raw: unknown) => (typeof raw === "number" ? raw.toLocaleString() : String(raw ?? "—"));

export function cellText(kind: CellKind, raw: unknown): string {
  if (raw == null || typeof raw === "object") return "—";
  switch (kind) {
    case "date": return formatTime(raw as string | number);
    case "duration": return formatDuration(Number(raw));
    case "bytes": return formatBytes(Number(raw));
    default: return String(raw);
  }
}

/** The texts that a filter searches. A user can also paste the plain value of a status or a count. */
export function filterTexts(kind: CellKind, raw: unknown): string[] {
  if (raw == null || typeof raw === "object") return [];
  if (FORMATTED.has(kind)) return [cellText(kind, raw)];
  const plain = String(raw);
  if (kind === "status") return [plain, statusLabel(plain)];
  if (kind === "count") return [plain, countText(raw)];
  return [plain];
}

/** The text for a copy or an export. The table shows a shorter form of a long duration. */
export function exactText(kind: CellKind, raw: unknown): string {
  const isDuration = kind === "duration" && raw != null && typeof raw !== "object";
  return isDuration ? formatExactDuration(Number(raw)) : cellText(kind, raw);
}

function sortValue<T>(col: Col<T>, row: T): unknown {
  if (col.sortValue) return col.sortValue(row);
  return col.usage ? col.usage(row).used : col.accessor(row);
}

export const cellSortKey = <T,>(col: Col<T>, row: T) => sortKey(String(sortValue(col, row) ?? ""));

// A spreadsheet reads a quoted cell as one cell, also with a line break in it.
export const tsvLine = (cells: string[]) =>
  cells.map((text) => (/[\t\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text)).join("\t");

export const cellCopyText = <T,>(col: Col<T>, row: T) => exactText(col.kind ?? "text", col.accessor(row));

/** The rows as text for a spreadsheet. */
export const rowsAsTsv = <T,>(rows: T[], columns: Col<T>[]) =>
  rows.map((row) => tsvLine(columns.map((col) => cellCopyText(col, row)))).join("\n");
