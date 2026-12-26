import { createMemo } from "solid-js";
import DataTable, { type Col } from "../../components/DataTable";
import FilterInput from "../../components/FilterInput";
import PaneHeader from "../../components/PaneHeader";
import type { Connection } from "../../connections/types";
import { copyOrReport } from "../../clipboard";
import { counted } from "../../format";
import { sortByName } from "../../sortOrder";
import { sparkQuery } from "../spark/query";
import { fullName, method, type Named, ownError, sampleQuery, type TableName, toRow } from "./tables";

const TABLE_COLUMNS: Col<Named>[] = [
  { id: "name", header: "Table", accessor: (t) => t.name, width: 240, flexible: true },
];

export function TablesPane(props: {
  conn: () => Connection; database: string; selected: string | null; onSelect: (table: string) => void;
  filter: string; onFilter: (filter: string) => void; serverError: string | null;
}) {
  const tables = sparkQuery<string[]>(props.conn, method(props.conn, "tables"), () => ({
    database: props.database,
  }));
  const rows = createMemo(() => sortByName(tables.data() ?? [], String).map(toRow));
  const inDatabase = ({ name }: Named): TableName => ({ database: props.database, name });
  return (
    <div class="pane">
      <PaneHeader>
        <span class="pane-title">{tables.data() ? counted(rows().length, "table") : "Tables"} in {props.database}</span>
        <FilterInput class="pane-filter" placeholder="Filter" label="Filter tables" value={props.filter} onChange={props.onFilter} />
      </PaneHeader>
      <DataTable
        tableKey={`hive-tables:${props.conn().id}`}
        data={rows()}
        columns={TABLE_COLUMNS}
        rowKey={(t) => t.name}
        loading={tables.loading()}
        error={ownError(tables.error(), props.serverError)}
        onRetry={tables.reload}
        emptyText={tables.error() ? "Could not read the tables" : "No tables"}
        selectedKey={props.selected}
        onSelect={(t) => props.onSelect(t.name)}
        rowMenu={(t) => [
          { label: "Copy Full Name", onClick: () => copyOrReport(fullName(inDatabase(t))) },
          { label: "Copy SELECT", onClick: () => copyOrReport(sampleQuery(inDatabase(t))) },
        ]}
        filter={props.filter}
        hideChooser
      />
    </div>
  );
}
