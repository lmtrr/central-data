import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import Copy from "lucide-solid/icons/copy";
import FolderOpen from "lucide-solid/icons/folder-open";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import DataTable, { type Col } from "../components/DataTable";
import PopupMenu from "../components/PopupMenu";
import SplitPane from "../components/SplitPane";
import Tabs from "../components/Tabs";
import PaneHeader from "../components/PaneHeader";
import { registerHeaderActions, unregisterHeaderChrome } from "../breadcrumb";
import { storagePlaces, type StoragePlace } from "../connections/location";
import type { Connection } from "../connections/types";
import { copyText } from "../contextmenu";
import { formatTime } from "../format";
import { onRefreshRequest } from "../refresh";
import { reportError, trackLoading } from "../status";
import { openFolder, state } from "../store";
import { invalidateConnection, sparkQuery } from "./spark/query";
import { LABELS } from "../spark/labels";
import { createTable, ddlGap, type DdlTable, quoted } from "./tableDdl";

interface HiveColumn { name: string; type: string | null; comment: string | null }

interface HiveTable extends DdlTable {
  owner: string | null;
  createdAt: number | null;
  viewText: string | null;
}

interface HivePartitions { names: string[]; total: number }

interface Named { name: string }
type ColumnRow = HiveColumn & { position: number; partitionKey: boolean };
type DetailTab = "Columns" | "Partitions" | "Properties" | "DDL" | "View SQL";

const PARTITION_LIMIT = 10_000;
const SAMPLE_ROWS = 100;
const LIST_PAGE_SIZE = 500;

const DB_COLUMNS: Col<Named>[] = [
  { id: "name", header: "Database", accessor: (d) => d.name, width: 200 },
];
const TABLE_COLUMNS: Col<Named>[] = [
  { id: "name", header: "Table", accessor: (t) => t.name, width: 240 },
];
const PARTITION_COLUMNS: Col<Named>[] = [
  { id: "name", header: "Partition", accessor: (p) => p.name, width: 320 },
];
const COLUMN_COLUMNS: Col<ColumnRow>[] = [
  { id: "position", header: "#", kind: "number", accessor: (c) => c.position, width: 50 },
  { id: "name", header: "Name", accessor: (c) => c.name, width: 180 },
  { id: "type", header: "Type", accessor: (c) => c.type, width: 160 },
  { id: "key", header: "Key", accessor: (c) => (c.partitionKey ? "Partition key" : ""), width: 100 },
  { id: "comment", header: "Comment", accessor: (c) => c.comment ?? "", width: 200 },
];

// AWS Glue has the same methods and results as the Hive metastore.
const method = (conn: () => Connection, name: string) => `${conn().type}.${name}`;
const toRow = (name: string): Named => ({ name });
const isView = (table: HiveTable) => table.type?.includes("VIEW") ?? false;
const sampleQuery = (table: HiveTable) =>
  `SELECT * FROM ${quoted(table.database)}.${quoted(table.name)} LIMIT ${SAMPLE_ROWS}`;
const copy = (text: string) => void copyText(text).catch(reportError);

export default function HiveView(props: { conn: Connection; tabKey: string }) {
  const conn = () => props.conn;
  const [database, setDatabase] = createSignal<string | null>(null);
  const [table, setTable] = createSignal<string | null>(null);
  const [filter, setFilter] = createSignal("");
  const databases = sparkQuery<string[]>(conn, method(conn, "databases"), () => ({}));
  const rows = createMemo(() => (databases.data() ?? []).map(toRow));

  function refresh() {
    invalidateConnection(conn().id);
  }
  onCleanup(onRefreshRequest(props.tabKey, refresh));
  createEffect(() => registerHeaderActions(props.tabKey,
    <button class="icon-btn" title="Refresh (⌘R)" onClick={refresh}><RefreshCw /></button>));
  onCleanup(() => unregisterHeaderChrome(props.tabKey));

  function selectDatabase(name: string) {
    if (name === database()) return;
    setTable(null);
    setDatabase(name);
  }

  return (
    <div class="editor">
      <SplitPane
        direction="horizontal"
        persistKey={`hive-databases:${conn().id}`}
        defaultRatio={0.22}
        first={
          <div class="pane">
            <PaneHeader>
              <span class="pane-title">{rows().length} databases</span>
              <input
                class="pane-filter"
                placeholder="Filter"
                aria-label="Filter databases"
                value={filter()}
                onInput={(e) => setFilter(e.currentTarget.value)}
              />
            </PaneHeader>
            <DataTable
              tableKey={`hive-dbs:${conn().id}`}
              data={rows()}
              columns={DB_COLUMNS}
              rowKey={(d) => d.name}
              loading={databases.loading()}
              error={databases.error()}
              onRetry={refresh}
              emptyText="No databases"
              selectedKey={database()}
              onSelect={(d) => selectDatabase(d.name)}
              filter={filter()}
              hideChooser
            />
          </div>
        }
        second={
          <Show when={database()} keyed fallback={<div class="nothing">{LABELS.nothingSelected}</div>}>
            {(name) => (
              <SplitPane
                direction="horizontal"
                persistKey={`hive-tables:${conn().id}`}
                defaultRatio={0.35}
                first={<TablesPane conn={conn} database={name} selected={table()} onSelect={setTable} />}
                second={
                  <Show when={table()} fallback={<div class="nothing">Select a table to see its columns.</div>}>
                    {(selected) => <TableDetail conn={conn} database={name} table={selected()} />}
                  </Show>
                }
              />
            )}
          </Show>
        }
      />
    </div>
  );
}

function TablesPane(props: {
  conn: () => Connection; database: string; selected: string | null; onSelect: (table: string) => void;
}) {
  const [filter, setFilter] = createSignal("");
  const tables = sparkQuery<string[]>(props.conn, method(props.conn, "tables"), () => ({
    database: props.database,
  }));
  const rows = createMemo(() => (tables.data() ?? []).map(toRow));
  return (
    <div class="pane">
      <PaneHeader>
        <span class="pane-title">{rows().length} tables in {props.database}</span>
        <input
          class="pane-filter"
          placeholder="Filter"
          aria-label="Filter tables"
          value={filter()}
          onInput={(e) => setFilter(e.currentTarget.value)}
        />
      </PaneHeader>
      <DataTable
        tableKey={`hive-tables:${props.conn().id}`}
        data={rows()}
        columns={TABLE_COLUMNS}
        rowKey={(t) => t.name}
        pageSize={LIST_PAGE_SIZE}
        loading={tables.loading()}
        error={tables.error()}
        onRetry={tables.reload}
        emptyText="No tables"
        selectedKey={props.selected}
        onSelect={(t) => props.onSelect(t.name)}
        filter={filter()}
        hideChooser
      />
    </div>
  );
}

function TableDetail(props: { conn: () => Connection; database: string; table: string }) {
  const [picked, setPicked] = createSignal<DetailTab>("Columns");
  const info = sparkQuery<HiveTable>(props.conn, method(props.conn, "table"), () => ({
    database: props.database,
    table: props.table,
  }));
  trackLoading(info.loading);
  const tabs = (table: HiveTable): DetailTab[] => isView(table)
    ? ["Columns", "Partitions", "Properties", "View SQL"]
    : ["Columns", "Partitions", "Properties", "DDL"];
  const active = (table: HiveTable) => (tabs(table).includes(picked()) ? picked() : "Columns");
  return (
    <div class="pane">
      <Show when={info.error()}>
        <div class="error-banner"><span class="msg">{info.error()}</span><button onClick={info.reload}>Retry</button></div>
      </Show>
      <Show when={info.data()}>
        {(table) => (
          <>
            <div class="detail-header">
              <span class="app-name">{table().name}</span>
              <span class="app-id">{[table().type, table().format].filter(Boolean).join(" · ")}</span>
            </div>
            <div class="toolbar">
              <button onClick={() => copy(`${table().database}.${table().name}`)}><Copy size={13} /> Copy name</button>
              <button onClick={() => copy(sampleQuery(table()))}><Copy size={13} /> Copy SELECT</button>
              <button disabled={!table().location} onClick={() => copy(table().location ?? "")}>
                <Copy size={13} /> Copy location
              </button>
              <OpenLocation location={table().location} />
            </div>
            <Tabs tabs={tabs(table())} active={active(table())} onSelect={setPicked} />
            <Show when={active(table()) === "Columns"}><ColumnsTab conn={props.conn} table={table()} /></Show>
            <Show when={active(table()) === "Partitions"}><PartitionsTab conn={props.conn} table={table()} /></Show>
            <Show when={active(table()) === "Properties"}><PropertiesTab table={table()} /></Show>
            <Show when={active(table()) === "DDL"}><DdlTab table={table()} /></Show>
            <Show when={active(table()) === "View SQL"}>
              <div class="console-text nowrap">
                <pre class="hdfs-text">{table().viewText ?? "The catalog has no SQL for this view."}</pre>
              </div>
            </Show>
          </>
        )}
      </Show>
    </div>
  );
}

function OpenLocation(props: { location: string | null }) {
  const [menuAt, setMenuAt] = createSignal<{ x: number; y: number } | null>(null);
  const places = createMemo(() => storagePlaces(props.location, state.connections));
  const open = (place: StoragePlace) => openFolder(place.conn, place.folder);

  function select(button: HTMLElement) {
    if (places().length === 1) return open(places()[0]);
    const { left, bottom } = button.getBoundingClientRect();
    setMenuAt({ x: left, y: bottom + 2 });
  }

  return (
    <Show when={places().length > 0}>
      <button onClick={(e) => select(e.currentTarget)}><FolderOpen size={13} /> Open location</button>
      <Show when={menuAt()}>
        {(at) => (
          <PopupMenu
            x={at().x} y={at().y}
            onClose={() => setMenuAt(null)}
            items={places().map((place) => ({ label: place.conn.name, onClick: () => open(place) }))}
          />
        )}
      </Show>
    </Show>
  );
}

function ColumnsTab(props: { conn: () => Connection; table: HiveTable }) {
  const rows = createMemo<ColumnRow[]>(() => [
    ...props.table.columns.map((column) => ({ ...column, partitionKey: false })),
    ...props.table.partitionKeys.map((column) => ({ ...column, partitionKey: true })),
  ].map((column, index) => ({ ...column, position: index + 1 })));
  return (
    <DataTable
      tableKey={`hive-columns:${props.conn().id}`}
      data={rows()}
      columns={COLUMN_COLUMNS}
      rowKey={(c) => String(c.position)}
      emptyText="No columns"
    />
  );
}

function PartitionsTab(props: { conn: () => Connection; table: HiveTable }) {
  const [filter, setFilter] = createSignal("");
  const partitioned = () => props.table.partitionKeys.length > 0;
  const partitions = sparkQuery<HivePartitions>(props.conn, method(props.conn, "partitions"), () => ({
    database: props.table.database,
    table: props.table.name,
    limit: PARTITION_LIMIT,
  }), undefined, partitioned);
  const rows = createMemo(() => (partitions.data()?.names ?? []).map(toRow));
  return (
    <Show when={partitioned()} fallback={<div class="nothing">This table has no partition keys.</div>}>
      <div class="toolbar">
        <input placeholder="Filter" aria-label="Filter partitions" value={filter()} onInput={(e) => setFilter(e.currentTarget.value)} />
      </div>
      <Show when={(partitions.data()?.total ?? 0) > rows().length}>
        <div class="console-note">
          {`The list has the ${rows().length.toLocaleString()} newest partitions of ${partitions.data()!.total.toLocaleString()}.`}
        </div>
      </Show>
      <DataTable
        tableKey={`hive-partitions:${props.conn().id}`}
        data={rows()}
        columns={PARTITION_COLUMNS}
        rowKey={(p) => p.name}
        loading={partitions.loading()}
        error={partitions.error()}
        onRetry={partitions.reload}
        emptyText="The catalog has no partitions for this table"
        pageSize={LIST_PAGE_SIZE}
        filter={filter()}
        hideChooser
      />
    </Show>
  );
}

function DdlTab(props: { table: HiveTable }) {
  const statement = createMemo(() => createTable(props.table));
  return (
    <Show when={!ddlGap(props.table)} fallback={<div class="nothing">{ddlGap(props.table)}</div>}>
      <div class="toolbar">
        <button onClick={() => copy(statement())}><Copy size={13} /> Copy DDL</button>
      </div>
      <div class="console-text nowrap"><pre class="hdfs-text">{statement()}</pre></div>
    </Show>
  );
}

function PropertiesTab(props: { table: HiveTable }) {
  const rows = createMemo<[string, string][]>(() => [
    ["Type", props.table.type ?? "—"],
    ["Owner", props.table.owner ?? "—"],
    ["Created", formatTime(props.table.createdAt)],
    ["Location", props.table.location ?? "—"],
    ["Format", props.table.format ?? "—"],
    ["Input format", props.table.inputFormat ?? "—"],
    ["Output format", props.table.outputFormat ?? "—"],
    ["SerDe", props.table.serde ?? "—"],
    ["Bucket columns", props.table.bucketColumns.join(", ") || "—"],
    ["Sort columns", props.table.sortColumns.join(", ") || "—"],
    ...props.table.parameters.map(({ name, value }): [string, string] => [name, value ?? "—"]),
  ]);
  return (
    <div class="kv-grid" style={{ flex: 1 }}>
      <table>
        <For each={rows()}>
          {([name, value]) => <tr><td class="k" title={name}>{name}</td><td title={value}>{value}</td></tr>}
        </For>
      </table>
    </div>
  );
}
