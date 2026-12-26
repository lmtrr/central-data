import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js";
import { registerHeaderActions, unregisterHeaderChrome } from "../breadcrumb";
import FilterInput from "../components/FilterInput";
import DataTable from "../components/DataTable";
import RefreshButton from "../components/RefreshButton";
import Segmented from "../components/Segmented";
import SplitPane from "../components/SplitPane";
import type { Connection } from "../connections/types";
import { counted } from "../format";
import { onRefreshRequest } from "../refresh";
import { reportInfo } from "../status";
import { clearAppSelection, pendingAppSelection } from "../viewRequests";
import { forgetMissingRow } from "./missingRow";
import { createServerSignal } from "./serverSignal";
import { invalidateConnection } from "./spark/query";
import {
  cachedFilterOf, CLUSTER_COLUMNS, type ClusterPage, clusterParams, CLUSTERS_METHOD, elapsed, type EmrCluster, STATE_FILTERS, type StateFilter, type Timed,
} from "./emr/clusters";
import { ClusterPane, type DetailTab } from "./emr/ClusterPane";
import { emrPages, PartialNote } from "./emr/pages";

export default function EmrView(props: { conn: Connection; tabKey: string }) {
  const conn = () => props.conn;
  const [stateFilter, setStateFilter] = createSignal<StateFilter>("Active");
  const [filter, setFilter] = createSignal("");
  const [selectedId, setSelectedId] = createServerSignal<string | null>(conn, null);
  const [detailTab, setDetailTab] = createSignal<DetailTab>("Details");

  const list = emrPages<ClusterPage>(conn, CLUSTERS_METHOD, () => clusterParams(stateFilter()));
  const clusters = createMemo(() => (list.pages() ?? []).flatMap((page) => page.clusters)
    .map((c) => ({ ...c, elapsed: elapsed(c.createdAt, c.endedAt, list.loadedAt()) })));
  const selected = createMemo<Timed<EmrCluster> | null>((last) => {
    const listed = clusters().find((c) => c.id === selectedId());
    if (listed) return listed;
    // The pane stays open while the list of a new state filter loads.
    return !list.pages() && last?.id === selectedId() ? last : null;
  }, null);
  forgetMissingRow({ list: list.pages, selectedId, row: selected, clear: () => setSelectedId(null) });
  createEffect(() => {
    const connId = conn().id;
    const want = pendingAppSelection(connId);
    if (!want) return;
    const listed = clusters().some((c) => c.id === want);
    const cachedFilter = listed ? stateFilter() : cachedFilterOf(connId, want);
    if (cachedFilter && cachedFilter !== stateFilter()) {
      setStateFilter(cachedFilter);
      return;
    }
    // A cached list can be old. The new list can lack the cluster, because its state changed.
    if (list.fetching()) return;
    clearAppSelection(connId);
    if (listed) {
      setFilter("");
      setSelectedId(want);
      return;
    }
    // The table shows the error of a list that did not load.
    if (list.pages()) reportInfo(`The loaded EMR lists do not have cluster ${want}.`);
  });

  // There is no automatic refresh, because EMR has low request limits.
  const refresh = () => invalidateConnection(conn().id);
  onCleanup(onRefreshRequest(props.tabKey, refresh));
  createEffect(() => registerHeaderActions(props.tabKey,
    <RefreshButton connId={conn().id} onClick={refresh} />));
  onCleanup(() => unregisterHeaderChrome(props.tabKey));

  return (
    <div class="editor">
      <div class="toolbar">
        <FilterInput placeholder="Filter" value={filter()} onChange={setFilter} />
        <Segmented label="State" choices={STATE_FILTERS} value={stateFilter()} onPick={setStateFilter} />
      </div>
      <PartialNote list={list} loaded={counted(clusters().length, "cluster")} />
      <SplitPane
        direction="vertical"
        persistKey={`emr-clusters:${conn().id}`}
        defaultRatio={0.5}
        open={!!selected()}
        onClose={() => setSelectedId(null)}
        first={
          <DataTable
            tableKey={`emr-clusters:${conn().id}`}
            data={clusters()}
            columns={CLUSTER_COLUMNS}
            initialSorting={[{ id: "created", desc: true }]}
            rowKey={(c) => c.id}
            loading={list.loading()}
            error={list.error()}
            onRetry={list.retry}
            emptyText={list.hasMore() ? "No clusters in the loaded pages" : "No clusters"}
            noMatchText={list.hasMore() ? "No loaded clusters match the filter" : undefined}
            filter={filter()}
            selectedKey={selectedId()}
            onSelect={(c) => setSelectedId(c.id)}
          />
        }
        second={
          <Show when={selected()?.id} keyed>
            {(id) => (
              <ClusterPane conn={conn} id={id} name={selected()?.name ?? id} tab={detailTab()} onTab={setDetailTab} />
            )}
          </Show>
        }
      />
    </div>
  );
}
