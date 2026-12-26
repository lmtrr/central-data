import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js";
import DataTable, { type Col } from "../../components/DataTable";
import FilterInput from "../../components/FilterInput";
import type { Connection } from "../../connections/types";
import { copyOrReport } from "../../clipboard";
import { sparkQuery } from "../spark/query";
import { partitionCondition } from "./tableDdl";
import { type HiveTable, method, type Named, ownError, sampleQuery, toRow } from "./tables";

interface HivePartitions { names: string[]; total: number }

const PARTITION_LIMIT = 10_000;
const FILTER_DELAY_MS = 500;
const LIST_PAGE_SIZE = 500;
const PARTITION_COLUMNS: Col<Named>[] = [
  { id: "name", header: "Partition", accessor: (p) => p.name, width: 320, flexible: true },
];

export function PartitionsTab(props: { conn: () => Connection; table: HiveTable; serverError: string | null }) {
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
    return `${matches.total.toLocaleString()} of ${total} partitions ${matches.total === 1 ? "has" : "have"} this text.${shown}`;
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
