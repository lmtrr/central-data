import { createSignal, onCleanup, Show } from "solid-js";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import DataTable, { type Col } from "../components/DataTable";
import SplitPane from "../components/SplitPane";
import PaneHeader from "../components/PaneHeader";
import { ColumnsChooser } from "../components/ColumnsChooser";
import type { Connection } from "../connections/types";
import { onRefreshRequest } from "../refresh";
import { invalidateConnection, sparkQuery } from "./spark/query";
import { LABELS } from "../spark/labels";

const DB_COLUMNS: Col<{ name: string }>[] = [
  { id: "name", header: "Database", accessor: (d) => d.name, width: 200 },
];
const TABLE_COLUMNS: Col<{ name: string }>[] = [
  { id: "name", header: "Table", accessor: (t) => t.name, width: 240 },
];

interface HiveTable { name?: string; tableName?: string; [k: string]: unknown }

export default function HiveView(props: { conn: Connection; tabKey: string }) {
  const conn = () => props.conn;
  const [selected, setSelected] = createSignal<string | null>(null);
  const [dbFilter, setDbFilter] = createSignal("");
  const dbs = sparkQuery<(string | { name: string })[]>(conn, "hive.databases", () => ({ uri: conn().hive?.uri }));
  const dbNames = () => (dbs.data() ?? []).map((d) => (typeof d === "string" ? d : d.name));

  function refresh() {
    invalidateConnection(conn().id);
  }
  onCleanup(onRefreshRequest(props.tabKey, refresh));

  return (
    <div class="editor">
      <div class="toolbar">
        <button class="icon-btn" title="Refresh" onClick={refresh}><RefreshCw /></button>
      </div>
      <SplitPane
        direction="horizontal"
        persistKey={`hive:${conn().id}`}
        first={
          <div class="pane">
            <PaneHeader
              right={<ColumnsChooser tableKey={`hive-dbs:${conn().id}`} />}
            >
              <span class="pane-title">{dbNames().length} databases</span>
              <input
                class="pane-filter"
                placeholder="Filter"
                value={dbFilter()}
                onInput={(e) => setDbFilter(e.currentTarget.value)}
              />
            </PaneHeader>
            <DataTable
              tableKey={`hive-dbs:${conn().id}`}
              data={dbNames().map((name) => ({ name }))}
              columns={DB_COLUMNS}
              rowKey={(d) => d.name}
              loading={dbs.loading()}
              error={dbs.error()}
              onRetry={refresh}
              emptyText="No databases"
              selectedKey={selected()}
              onSelect={(d) => setSelected(d.name)}
              filter={dbFilter()}
              hideChooser
            />
          </div>
        }
        second={
          <Show when={selected()} fallback={<div class="nothing">{LABELS.nothingSelected}</div>}>
            <TablesPane conn={conn} database={selected()!} />
          </Show>
        }
      />
    </div>
  );
}

function TablesPane(props: { conn: () => Connection; database: string }) {
  const tables = sparkQuery<HiveTable[]>(props.conn, "hive.tables", () => ({
    uri: props.conn().hive?.uri,
    database: props.database,
  }));
  const rows = () => (tables.data() ?? []).map((t) => ({ name: t.name ?? t.tableName ?? String(t) }));
  return (
    <div class="pane">
      <PaneHeader
        right={<ColumnsChooser tableKey={`hive-tables:${props.conn().id}`} />}
      >
        <span class="pane-title">{rows().length} tables in {props.database}</span>
      </PaneHeader>
      <DataTable
        tableKey={`hive-tables:${props.conn().id}`}
        data={rows()}
        columns={TABLE_COLUMNS}
        rowKey={(t) => t.name}
        loading={tables.loading()}
        error={tables.error()}
        onRetry={tables.reload}
        emptyText="No tables"
        hideChooser
      />
    </div>
  );
}
