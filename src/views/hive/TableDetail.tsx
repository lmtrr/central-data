import { createMemo, createSignal, For, Show } from "solid-js";
import Copy from "lucide-solid/icons/copy";
import DetailGrid, { type Detail } from "../../components/DetailGrid";
import OpenLocation from "../../components/OpenLocation";
import Tabs from "../../components/Tabs";
import type { Connection } from "../../connections/types";
import { copyOrReport } from "../../clipboard";
import { formatBytes, formatTime, statusLabel } from "../../format";
import { trackLoading } from "../../status";
import { sparkQuery } from "../spark/query";
import { createTable, ddlGap } from "./tableDdl";
import { tableStatistics } from "./tableStatistics";
import { fullName, type HiveTable, isView, method, ownError, sampleQuery } from "./tables";
import { ColumnsTab } from "./ColumnsTab";
import { PartitionsTab } from "./PartitionsTab";

type DetailTab = "Columns" | "Partitions" | "Properties" | "DDL" | "View SQL";

export function TableDetail(props: {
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
