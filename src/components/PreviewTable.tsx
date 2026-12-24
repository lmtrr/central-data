import { createMemo, Show } from "solid-js";
import { columnValues, contentWidth } from "./contentWidth";
import DataTable, { type Col } from "./DataTable";

export interface PreviewResult {
  format?: string;
  schema?: { name: string; type?: string }[];
  rows?: unknown[][];
  /** Tells why rows are missing. */
  note?: string;
}

function cellValue(value: unknown): unknown {
  return value != null && typeof value === "object" ? JSON.stringify(value) : value;
}

interface Shown {
  names: string[];
  /** The names in the first page of the table. The key stays when the table gets more columns. */
  key: string;
  /** Each width comes from the first page that has the column, so the columns do not move on the next page. */
  widths: number[];
}

const newTable = (names: string[], widths: number[]): Shown => ({ names, key: JSON.stringify(names), widths });

/** The widths of the columns from the given position to the end. */
function newWidths(names: string[], rows: unknown[][], from: number): number[] {
  return names.slice(from).map((name, i) => contentWidth(name, columnValues(rows, (row) => cellValue(row[from + i]))));
}

function hasSameStart(a: string[], b: string[]): boolean {
  const length = Math.min(a.length, b.length);
  return a.slice(0, length).every((name, i) => name === b[i]);
}

interface Props {
  tableKey: string;
  preview: PreviewResult | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}

export default function PreviewTable(props: Props) {
  // The table keeps its sort and its hidden columns by position, so different columns need a new table.
  // A page of a CSV file can have more unnamed columns at the end than another page.
  const shown = createMemo<Shown>((previous) => {
    const names = (props.preview?.schema ?? []).map((f) => f.name);
    const rows = props.preview?.rows ?? [];
    if (previous.names.length === 0 || !hasSameStart(previous.names, names)) return newTable(names, newWidths(names, rows, 0));
    if (names.length <= previous.names.length) return previous;
    return { ...previous, names, widths: [...previous.widths, ...newWidths(names, rows, previous.names.length)] };
  }, newTable([], []));
  const columns = createMemo<Col<unknown[]>[]>(() =>
    shown().names.map((name, i) => ({
      id: `c${i}`,
      header: name,
      accessor: (row) => cellValue(row[i]),
      width: shown().widths[i],
    })),
  );
  return (
    <>
      <Show when={props.preview?.note}>
        {(note) => <div class="console-note info"><span>{note()}</span></div>}
      </Show>
      <Show when={shown().key} keyed>
        {(key) => (
          <DataTable
            tableKey={`${props.tableKey}:${key}`}
            data={props.preview?.rows ?? []}
            columns={columns()}
            rowKey={(_, index) => String(index)}
            loading={props.loading}
            error={props.error}
            onRetry={props.onRetry}
            emptyText="No rows"
          />
        )}
      </Show>
    </>
  );
}
