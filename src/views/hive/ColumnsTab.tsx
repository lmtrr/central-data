import { createMemo, createSignal } from "solid-js";
import DataTable, { type Col } from "../../components/DataTable";
import FilterInput from "../../components/FilterInput";
import type { Connection } from "../../connections/types";
import { copyOrReport } from "../../clipboard";
import { quoted } from "./tableDdl";
import type { HiveColumn, HiveTable } from "./tables";

type ColumnRow = HiveColumn & { position: number; partitionKey: boolean };
const KEY_COLUMN = "key";
const COLUMN_COLUMNS: Col<ColumnRow>[] = [
  { id: "position", header: "#", kind: "number", accessor: (c) => c.position, width: 50 },
  { id: "name", header: "Name", accessor: (c) => c.name, width: 180 },
  { id: "type", header: "Type", accessor: (c) => c.type, width: 160 },
  { id: KEY_COLUMN, header: "Key", accessor: (c) => (c.partitionKey ? "Partition key" : ""), width: 100 },
  { id: "comment", header: "Comment", accessor: (c) => c.comment ?? "", width: 200 },
];

export function ColumnsTab(props: { conn: () => Connection; table: HiveTable }) {
  const [filter, setFilter] = createSignal("");
  const rows = createMemo<ColumnRow[]>(() => [
    ...props.table.columns.map((column) => ({ ...column, partitionKey: false })),
    ...props.table.partitionKeys.map((column) => ({ ...column, partitionKey: true })),
  ].map((column, index) => ({ ...column, position: index + 1 })));
  const columns = createMemo(() => COLUMN_COLUMNS.filter((c) => c.id !== KEY_COLUMN || props.table.partitionKeys.length > 0));
  return (
    <>
      <div class="toolbar">
        <FilterInput placeholder="Filter" label="Filter columns" value={filter()} onChange={setFilter} />
      </div>
      <DataTable
        tableKey={`hive-columns:${props.conn().id}`}
        data={rows()}
        columns={columns()}
        rowKey={(c) => String(c.position)}
        rowMenu={() => [{
          label: "Copy Column List",
          onClick: () => copyOrReport(rows().map((c) => quoted(c.name)).join(", ")),
        }]}
        emptyText="No columns"
        filter={filter()}
      />
    </>
  );
}
