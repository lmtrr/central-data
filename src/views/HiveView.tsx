import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import Copy from "lucide-solid/icons/copy";
import DataTable, { type Col } from "../components/DataTable";
import DetailGrid, { type Detail } from "../components/DetailGrid";
import FilterInput from "../components/FilterInput";
import OpenLocation from "../components/OpenLocation";
import RefreshButton from "../components/RefreshButton";
import SplitPane from "../components/SplitPane";
import Tabs from "../components/Tabs";
import PaneHeader from "../components/PaneHeader";
import { registerHeaderActions, unregisterHeaderChrome } from "../breadcrumb";
import type { Connection } from "../connections/types";
import { copyOrReport } from "../clipboard";
import { counted, formatBytes, formatTime, statusLabel } from "../format";
import { onRefreshRequest } from "../refresh";
import { trackLoading } from "../status";
import { sortByName } from "../sortOrder";
import { onTableSelection } from "../viewRequests";
import { createServerSignal } from "./serverSignal";
import { invalidateConnection, sparkQuery } from "./spark/query";
import { createTable, ddlGap, type DdlTable, partitionCondition, quoted } from "./tableDdl";
import { tableStatistics } from "./tableStatistics";

interface HiveColumn { name: string; type: string | null; comment: string | null }

interface HiveTable extends DdlTable {
  owner: string | null;
  createdAt: number | null;
  viewText: string | null;
}

interface HivePartitions { names: string[]; total: number }

interface Named { name: string }
type TableName = Pick<HiveTable, "database" | "name">;
type ColumnRow = HiveColumn & { position: number; partitionKey: boolean };
type DetailTab = "Columns" | "Partitions" | "Properties" | "DDL" | "View SQL";

const PARTITION_LIMIT = 10_000;
const FILTER_DELAY_MS = 500;
const SAMPLE_ROWS = 100;
const LIST_PAGE_SIZE = 500;
// The number of databases and the filter fit in this width.
const MIN_PANE_WIDTH = 180;

const DB_COLUMNS: Col<Named>[] = [
  { id: "name", header: "Database", accessor: (d) => d.name, width: 200 },
];
const TABLE_COLUMNS: Col<Named>[] = [
  { id: "name", header: "Table", accessor: (t) => t.name, width: 240, flexible: true },
];
const PARTITION_COLUMNS: Col<Named>[] = [
  { id: "name", header: "Partition", accessor: (p) => p.name, width: 320, flexible: true },
];
const KEY_COLUMN = "key";
const COLUMN_COLUMNS: Col<ColumnRow>[] = [
  { id: "position", header: "#", kind: "number", accessor: (c) => c.position, width: 50 },
  { id: "name", header: "Name", accessor: (c) => c.name, width: 180 },
  { id: "type", header: "Type", accessor: (c) => c.type, width: 160 },
  { id: KEY_COLUMN, header: "Key", accessor: (c) => (c.partitionKey ? "Partition key" : ""), width: 100 },
  { id: "comment", header: "Comment", accessor: (c) => c.comment ?? "", width: 200 },
];

// AWS Glue has the same methods and results as the Hive metastore.
const method = (conn: () => Connection, name: string) => `${conn().type}.${name}`;
const toRow = (name: string): Named => ({ name });
const isView = (table: HiveTable) => table.type?.includes("VIEW") ?? false;
const fullName = (table: TableName) => `${table.database}.${table.name}`;
const sampleQuery = (table: TableName, condition?: string) =>
  `SELECT * FROM ${quoted(table.database)}.${quoted(table.name)}${condition ? ` WHERE ${condition}` : ""} LIMIT ${SAMPLE_ROWS}`;

/** The error of one list, or null when the banner of the view shows the same error. */
const ownError = (error: string | null, serverError: string | null) => (error === serverError ? null : error);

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

function TablesPane(props: {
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

function TableDetail(props: {
  conn: () => Connection; database: string; table: string; serverError: string | null;
}) {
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
      <Show when={ownError(info.error(), props.serverError)}>
        {(error) => <div class="error-banner"><span class="msg">{error()}</span><button onClick={info.reload}>Retry</button></div>}
      </Show>
      <Show when={info.error() && info.error() === props.serverError && !info.data()}><div class="nothing">Could not read the table</div></Show>
      <Show when={info.data()}>
        {(table) => (
          <>
            <div class="detail-header">
              <span class="app-name">{table().name}</span>
              <span class="app-note">{[statusLabel(table().type ?? ""), table().format].filter(Boolean).join(" · ")}</span>
            </div>
            <div class="toolbar">
              <button onClick={() => copyOrReport(fullName(table()))}><Copy size={13} /> Copy name</button>
              <button onClick={() => copyOrReport(sampleQuery(table()))}><Copy size={13} /> Copy SELECT</button>
              <button disabled={!table().location} onClick={() => copyOrReport(table().location ?? "")}>
                <Copy size={13} /> Copy location
              </button>
              <OpenLocation location={table().location} label="Open location" />
            </div>
            <Tabs tabs={tabs(table())} active={active(table())} onSelect={setPicked} />
            {/* The filter of one table must not stay for the next table. */}
            <Show when={table().name} keyed>
              <Show when={active(table()) === "Columns"}><ColumnsTab conn={props.conn} table={table()} /></Show>
              <Show when={active(table()) === "Partitions"}><PartitionsTab conn={props.conn} table={table()} serverError={props.serverError} /></Show>
            </Show>
            <Show when={active(table()) === "Properties"}><PropertiesTab table={table()} /></Show>
            <Show when={active(table()) === "DDL"}><DdlTab table={table()} /></Show>
            <Show when={active(table()) === "View SQL"}>
              <Show when={table().viewText} fallback={<div class="nothing">The catalog has no SQL for this view.</div>}>
                {(sql) => <SqlText sql={sql()} copyLabel="Copy SQL" />}
              </Show>
            </Show>
          </>
        )}
      </Show>
    </div>
  );
}

function SqlText(props: { sql: string; copyLabel: string }) {
  return (
    <>
      <div class="toolbar">
        <button onClick={() => copyOrReport(props.sql)}><Copy size={13} /> {props.copyLabel}</button>
      </div>
      <div class="console-text nowrap"><pre class="hdfs-text">{props.sql}</pre></div>
    </>
  );
}

function ColumnsTab(props: { conn: () => Connection; table: HiveTable }) {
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

function PartitionsTab(props: { conn: () => Connection; table: HiveTable; serverError: string | null }) {
  const [filter, setFilter] = createSignal("");
  // The server searches only when the complete list is too long for the app.
  const [serverFilter, setServerFilter] = createSignal("");
  const partitioned = () => props.table.partitionKeys.length > 0;
  const partitions = sparkQuery<HivePartitions>(props.conn, method(props.conn, "partitions"), () => ({
    database: props.table.database,
    table: props.table.name,
    limit: PARTITION_LIMIT,
  }), undefined, partitioned);
  const tooLong = () => {
    const list = partitions.data();
    return !!list && list.total > list.names.length;
  };
  const searching = () => tooLong() && serverFilter() !== "";
  const found = sparkQuery<HivePartitions>(props.conn, method(props.conn, "partitions"), () => ({
    database: props.table.database,
    table: props.table.name,
    limit: PARTITION_LIMIT,
    filter: serverFilter(),
  }), undefined, searching);
  const list = () => (searching() ? found.data() : null) ?? partitions.data();
  function note(): string {
    const total = partitions.data()!.total.toLocaleString();
    if (!searching()) {
      return `The list has the last ${rows().length.toLocaleString()} of ${total} partitions in the order of their names. Use the filter to find the others.`;
    }
    if (found.error()) return `Could not search all ${total} partitions: ${found.error()}`;
    const matches = found.data();
    if (!matches) return `Searching all ${total} partitions…`;
    const shown = matches.total > matches.names.length ? ` The list has the last ${matches.names.length.toLocaleString()} of them.` : "";
    return `${matches.total.toLocaleString()} of ${total} partitions have this text.${shown}`;
  }
  createEffect(() => {
    const text = filter().trim();
    const timer = setTimeout(() => setServerFilter(text), FILTER_DELAY_MS);
    onCleanup(() => clearTimeout(timer));
  });
  const rows = createMemo(() => (list()?.names ?? []).map(toRow));
  function emptyText(): string {
    if (partitions.data()?.total) return "No partition has this text";
    return partitions.error() ? "Could not read the partitions" : "The catalog has no partitions for this table";
  }
  return (
    <Show when={partitioned()} fallback={<div class="nothing">This table has no partition keys.</div>}>
      <div class="toolbar">
        <FilterInput placeholder="Filter" label="Filter partitions" value={filter()} onChange={setFilter} />
      </div>
      <Show when={tooLong()}>
        <div class="console-note">
          {note()}
        </div>
      </Show>
      <DataTable
        tableKey={`hive-partitions:${props.conn().id}`}
        data={rows()}
        columns={PARTITION_COLUMNS}
        rowKey={(p) => p.name}
        loading={partitions.loading()}
        error={ownError(partitions.error(), props.serverError)}
        onRetry={partitions.reload}
        noMatchText="No partition has this text"
        rowMenu={(p) => [{
          label: "Copy SELECT",
          onClick: () => copyOrReport(sampleQuery(props.table, partitionCondition(props.table.partitionKeys, p.name))),
        }]}
        emptyText={emptyText()}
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
      <SqlText sql={statement()} copyLabel="Copy DDL" />
    </Show>
  );
}

function PropertiesTab(props: { table: HiveTable }) {
  const statistics = createMemo(() => tableStatistics(props.table.parameters, props.table.partitionKeys.length > 0));
  const statisticRows = (): Detail[] => {
    const { rows: rowCount, bytes, files } = statistics();
    const known: [string, string | undefined][] = [
      ["Rows", rowCount?.toLocaleString()],
      ["Size", bytes === undefined ? undefined : formatBytes(bytes)],
      ["Files", files?.toLocaleString()],
    ];
    return known.flatMap(([label, value]) => (value === undefined ? [] : [[`${label} (last statistics)`, value] satisfies Detail]));
  };
  const rows = createMemo<Detail[]>(() => [
    ["Type", props.table.type ?? "—"],
    ["Owner", props.table.owner ?? "—"],
    ["Created", formatTime(props.table.createdAt)],
    ["Location", props.table.location ?? "—", { wide: true }],
    ...statisticRows(),
    ["Format", props.table.format ?? "—"],
    ["Input format", props.table.inputFormat ?? "—"],
    ["Output format", props.table.outputFormat ?? "—"],
    ["SerDe", props.table.serde ?? "—"],
    ["Bucket columns", props.table.bucketColumns.join(", ") || "—"],
    ["Sort columns", props.table.sortColumns.join(", ") || "—"],
  ]);
  return (
    <div class="table-properties">
      <DetailGrid rows={rows()} />
      <Show when={props.table.parameters.length > 0}>
        <div class="kv-grid">
          <table>
            <For each={props.table.parameters}>
              {({ name, value }) => <tr><td class="k" title={name}>{name}</td><td title={value ?? undefined}>{value ?? "—"}</td></tr>}
            </For>
          </table>
        </div>
      </Show>
    </div>
  );
}
