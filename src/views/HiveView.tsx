import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js";
import DataTable, { type Col } from "../components/DataTable";
import FilterInput from "../components/FilterInput";
import RefreshButton from "../components/RefreshButton";
import SplitPane from "../components/SplitPane";
import PaneHeader from "../components/PaneHeader";
import { registerHeaderActions, unregisterHeaderChrome } from "../breadcrumb";
import type { Connection } from "../connections/types";
import { counted } from "../format";
import { onRefreshRequest } from "../refresh";
import { sortByName } from "../sortOrder";
import { onTableSelection } from "../viewRequests";
import { createServerSignal } from "./serverSignal";
import { invalidateConnection, sparkQuery } from "./spark/query";
import { method, type Named, toRow } from "./hive/tables";
import { TablesPane } from "./hive/TablesPane";
import { TableDetail } from "./hive/TableDetail";

// The number of databases and the filter fit in this width.
const MIN_PANE_WIDTH = 180;

const DB_COLUMNS: Col<Named>[] = [
  { id: "name", header: "Database", accessor: (d) => d.name, width: 200 },
];

export default function HiveView(props: { conn: Connection; tabKey: string }) {
  const conn = () => props.conn;
  const [database, setDatabase] = createServerSignal<string | null>(conn, null);
  const [table, setTable] = createServerSignal<string | null>(conn, null);
  const [filter, setFilter] = createSignal("");
  const [tableFilter, setTableFilter] = createServerSignal(conn, "");
  const databases = sparkQuery<string[]>(conn, method(conn, "databases"), () => ({}));
  const rows = createMemo(() => sortByName(databases.data() ?? [], String).map(toRow));
  const listFailed = () => !databases.data() && !!databases.error();

  function refresh() {
    invalidateConnection(conn().id);
  }
  onCleanup(onRefreshRequest(props.tabKey, refresh));
  createEffect(() => registerHeaderActions(props.tabKey,
    <RefreshButton connId={conn().id} onClick={refresh} />));
  onCleanup(() => unregisterHeaderChrome(props.tabKey));

  function selectDatabase(name: string) {
    if (name === database()) return;
    setTable(null);
    setTableFilter("");
    setDatabase(name);
  }

  onTableSelection(props.conn.id, (databaseName, tableName) => {
    setFilter("");
    setTableFilter("");
    setDatabase(databaseName);
    setTable(tableName);
  });

  return (
    <div class="editor">
      <Show when={databases.error()}>
        <div class="error-banner"><span class="msg">{databases.error()}</span><button onClick={refresh}>Retry</button></div>
      </Show>
      <Show when={!listFailed() || database()}>
        <SplitPane
          direction="horizontal"
          persistKey={`hive-databases:${conn().id}`}
          minPx={MIN_PANE_WIDTH}
          defaultRatio={0.22}
          first={
            <div class="pane">
              <PaneHeader>
                <span class="pane-title">{databases.data() ? counted(rows().length, "database") : "Databases"}</span>
                <FilterInput class="pane-filter" placeholder="Filter" label="Filter databases" value={filter()} onChange={setFilter} />
              </PaneHeader>
              <DataTable
                tableKey={`hive-dbs:${conn().id}`}
                data={rows()}
                columns={DB_COLUMNS}
                rowKey={(d) => d.name}
                loading={databases.loading()}
                emptyText={listFailed() ? "Could not read the databases" : "No databases"}
                selectedKey={database()}
                onSelect={(d) => selectDatabase(d.name)}
                filter={filter()}
                hideChooser
              />
            </div>
          }
          second={
            <Show when={database()} keyed fallback={<div class="nothing">Select a database to see its tables</div>}>
              {(name) => (
                <SplitPane
                  direction="horizontal"
                  persistKey={`hive-tables:${conn().id}`}
                  defaultRatio={0.35}
                  first={
                    <TablesPane
                      conn={conn} database={name} selected={table()} onSelect={setTable}
                      filter={tableFilter()} onFilter={setTableFilter} serverError={databases.error()}
                    />
                  }
                  second={
                    <Show when={table()} fallback={<div class="nothing">Select a table to see its columns</div>}>
                      {(selected) => <TableDetail conn={conn} database={name} table={selected()} serverError={databases.error()} />}
                    </Show>
                  }
                />
              )}
            </Show>
          }
        />
      </Show>
    </div>
  );
}
