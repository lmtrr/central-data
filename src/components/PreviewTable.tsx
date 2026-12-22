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

interface Props {
  tableKey: string;
  preview: PreviewResult | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}

export default function PreviewTable(props: Props) {
  const columns = createMemo<Col<unknown[]>[]>(() =>
    (props.preview?.schema ?? []).map((f, i) => ({
      id: `c${i}`,
      header: f.name,
      accessor: (row) => cellValue(row[i]),
    })),
  );
  // The table keeps its sort and its hidden columns by position, so other columns need a new table.
  const columnNames = createMemo(() => JSON.stringify((props.preview?.schema ?? []).map((f) => f.name)));
  return (
    <>
      <Show when={props.preview?.note}>
        {(note) => <div class="console-note info"><span>{note()}</span></div>}
      </Show>
      <Show when={columnNames()} keyed>
        {(names) => (
          <DataTable
            tableKey={`${props.tableKey}:${names}`}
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
