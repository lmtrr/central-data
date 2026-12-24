import { createMemo, Show } from "solid-js";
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
}

const newTable = (names: string[]): Shown => ({ names, key: JSON.stringify(names) });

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
    if (previous.names.length === 0 || !hasSameStart(previous.names, names)) return newTable(names);
    return names.length > previous.names.length ? { ...previous, names } : previous;
  }, newTable([]));
  const columns = createMemo<Col<unknown[]>[]>(() =>
    shown().names.map((name, i) => ({
      id: `c${i}`,
      header: name,
      accessor: (row) => cellValue(row[i]),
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
