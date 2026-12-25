import { errorText } from "../errorText";
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { createInfiniteQuery, type InfiniteData } from "@tanstack/solid-query";
import Copy from "lucide-solid/icons/copy";
import { registerHeaderActions, unregisterHeaderChrome } from "../breadcrumb";
import FilterInput from "../components/FilterInput";
import DetailGrid, { type Detail } from "../components/DetailGrid";
import DataTable, { type Col } from "../components/DataTable";
import OpenLocation from "../components/OpenLocation";
import DetailHeader from "../components/DetailHeader";
import RefreshButton from "../components/RefreshButton";
import SplitPane from "../components/SplitPane";
import Tabs from "../components/Tabs";
import { connExtras } from "../connections/params";
import type { Connection } from "../connections/types";
import { copyOrReport } from "../clipboard";
import { counted, formatTime, statusLabel } from "../format";
import { onRefreshRequest } from "../refresh";
import { callSidecar } from "../sidecar";
import { reportInfo, trackLoading } from "../status";
import { clearAppSelection, pendingAppSelection } from "../store";
import { forgetMissingRow } from "./missingRow";
import { createServerSignal } from "./serverSignal";
import { cacheMs, invalidateConnection, queryClient, sparkQuery, type Query } from "./spark/query";

const STATE_FILTERS = ["Active", "Terminated", "Failed", "All"] as const;
type StateFilter = (typeof STATE_FILTERS)[number];
const FILTER_STATES: Record<StateFilter, string[]> = {
  Active: ["STARTING", "BOOTSTRAPPING", "RUNNING", "WAITING", "TERMINATING"],
  Terminated: ["TERMINATED"],
  Failed: ["TERMINATED_WITH_ERRORS"],
  All: [],
};
const CLUSTERS_METHOD = "emr.clusters";
const DETAIL_TABS = ["Details", "Steps", "Instances"] as const;
type DetailTab = (typeof DETAIL_TABS)[number];

interface EmrCluster {
  id: string;
  name: string | null;
  state: string | null;
  stateReason: string | null;
  createdAt: string | null;
  readyAt: string | null;
  endedAt: string | null;
  normalizedInstanceHours: number | null;
}

interface EmrClusterDetail extends Omit<EmrCluster, "normalizedInstanceHours"> {
  stateReasonCode: string | null;
  releaseLabel: string | null;
  applications: { name: string | null; version: string | null }[];
  logUri: string | null;
  masterPublicDns: string | null;
  autoTerminate: boolean | null;
  terminationProtected: boolean | null;
  serviceRole: string | null;
  instanceProfile: string | null;
  subnetId: string | null;
  availabilityZone: string | null;
  instanceCollectionType: string | null;
  tags: { key: string | null; value: string | null }[];
}

interface EmrStep {
  id: string;
  name: string | null;
  state: string | null;
  actionOnFailure: string | null;
  jar: string | null;
  mainClass: string | null;
  args: string[];
  createdAt: string | null;
  startedAt: string | null;
  endedAt: string | null;
  failureReason: string | null;
  failureMessage: string | null;
  failureLogFile: string | null;
}

interface EmrInstances {
  id: string;
  name: string | null;
  role: string | null;
  market: string | null;
  instanceTypes: string[];
  requested: number | null;
  running: number | null;
  state: string | null;
}

interface Page { marker: string | null }
interface ClusterPage extends Page { clusters: EmrCluster[] }
interface StepPage extends Page { steps: EmrStep[] }
type Timed<T> = T & { elapsed: number | null };

// A cluster that waits is ready for steps. In other services, WAITING means that resources are missing.
const clusterTone = (c: Pick<EmrCluster, "state">) => (c.state === "WAITING" ? "success" : undefined);

const CLUSTER_COLUMNS: Col<Timed<EmrCluster>>[] = [
  { id: "name", header: "Name", accessor: (c) => c.name, width: 240, flexible: true },
  { id: "id", header: "ID", accessor: (c) => c.id, width: 150 },
  { id: "state", header: "State", kind: "status", accessor: (c) => c.state, tone: clusterTone, width: 180 },
  { id: "created", header: "Created", kind: "date", accessor: (c) => c.createdAt, width: 155 },
  { id: "elapsed", header: "Elapsed", kind: "duration", accessor: (c) => c.elapsed, width: 85 },
  { id: "hours", header: "Normalized hours", kind: "count", accessor: (c) => c.normalizedInstanceHours, width: 117 },
];

const STEP_COLUMNS: Col<Timed<EmrStep>>[] = [
  { id: "name", header: "Name", accessor: (s) => s.name, width: 240, flexible: true },
  { id: "state", header: "State", kind: "status", accessor: (s) => s.state, width: 130 },
  { id: "started", header: "Start time", kind: "date", accessor: (s) => s.startedAt, width: 170 },
  { id: "duration", header: "Duration", kind: "duration", accessor: (s) => s.elapsed, width: 100 },
];

const label = (code: string | null) => code && statusLabel(code);

const INSTANCE_COLUMNS: Col<EmrInstances>[] = [
  { id: "name", header: "Name", accessor: (i) => i.name, width: 180 },
  { id: "role", header: "Role", accessor: (i) => label(i.role), width: 90 },
  { id: "market", header: "Market", accessor: (i) => label(i.market), width: 130 },
  { id: "types", header: "Instance types", accessor: (i) => i.instanceTypes.join(", "), width: 220 },
  { id: "requested", header: "Requested", kind: "number", accessor: (i) => i.requested, width: 100 },
  { id: "running", header: "Running", kind: "number", accessor: (i) => i.running, width: 90 },
  { id: "state", header: "State", kind: "status", accessor: (i) => i.state, width: 140 },
  { id: "id", header: "ID", accessor: (i) => i.id, width: 170 },
];

const text = (value: string | null) => value || "—";
const yesNo = (value: boolean | null) => (value === null ? "—" : value ? "Yes" : "No");

function elapsed(start: string | null, end: string | null, now: number): number | null {
  if (!start) return null;
  return (end ? Date.parse(end) : now) - Date.parse(start);
}

function clusterParams(filter: StateFilter): Record<string, unknown> {
  const states = FILTER_STATES[filter];
  return states.length > 0 ? { states } : {};
}

function cachedFilterOf(connId: string, clusterId: string): StateFilter | undefined {
  return STATE_FILTERS.find((filter) => queryClient
    .getQueryData<InfiniteData<ClusterPage>>([connId, CLUSTERS_METHOD, clusterParams(filter)])
    ?.pages.some((page) => page.clusters.some((c) => c.id === clusterId)));
}

/** EMR writes the logs of a cluster to a folder with the ID of the cluster. */
function logFolder(cluster: EmrClusterDetail): string | null {
  return cluster.logUri && `${cluster.logUri.replace(/\/$/, "")}/${cluster.id}/`;
}

function emrPages<P extends Page>(conn: () => Connection, method: string, params: () => Record<string, unknown>) {
  const query = createInfiniteQuery(() => {
    const request = params();
    return {
      queryKey: [conn().id, method, request] as const,
      queryFn: ({ pageParam }: { pageParam: string | null }) => callSidecar<P>(
        method, { ...connExtras(conn()), ...request, ...(pageParam ? { marker: pageParam } : {}) }, conn().id),
      gcTime: cacheMs(method),
      initialPageParam: null as string | null,
      getNextPageParam: (last: P) => last.marker,
    };
  }, () => queryClient);
  const loadMore = () => void query.fetchNextPage();
  return {
    pages: () => query.data?.pages,
    loadedAt: () => query.dataUpdatedAt,
    loading: () => query.isLoading || query.isFetchingNextPage,
    fetching: () => query.isFetching,
    error: () => (query.error ? errorText(query.error) : null),
    hasMore: () => query.hasNextPage,
    loadMore,
    retry: () => (query.isFetchNextPageError ? loadMore() : void query.refetch()),
  };
}

function PartialNote(props: { list: ReturnType<typeof emrPages>; loaded: string }) {
  return (
    <Show when={props.list.hasMore()}>
      <div class="console-note info">
        <span>This list is partial. The app loaded {props.loaded}. The filter and the sort use only the loaded items.</span>
        <button disabled={props.list.fetching()} onClick={props.list.loadMore}>Load more</button>
      </div>
    </Show>
  );
}

function clusterDetails(cluster: EmrClusterDetail): Detail[] {
  return [
    ["Cluster ID", cluster.id],
    ["State", text(cluster.state), { status: true, tone: clusterTone(cluster) }],
    ["State reason", [cluster.stateReasonCode, cluster.stateReason].filter(Boolean).join(": ") || "—", { wide: true }],
    ["Created", formatTime(cluster.createdAt)],
    ["Ready", formatTime(cluster.readyAt)],
    ["Ended", formatTime(cluster.endedAt)],
    ["Release", text(cluster.releaseLabel)],
    ["Applications", cluster.applications.map((a) => [a.name, a.version].filter(Boolean).join(" ")).join(", ") || "—", { wide: true }],
    ["Log URI", text(cluster.logUri), { wide: true }],
    ["Master public DNS", text(cluster.masterPublicDns)],
    ["Terminate after the last step", yesNo(cluster.autoTerminate)],
    ["Termination protection", yesNo(cluster.terminationProtected)],
    ["Service role", text(cluster.serviceRole)],
    ["Instance profile", text(cluster.instanceProfile)],
    ["Subnet", text(cluster.subnetId)],
    ["Availability zone", text(cluster.availabilityZone)],
    ["Instance collection", text(label(cluster.instanceCollectionType))],
    ["Tags", cluster.tags.map((tag) => `${tag.key} = ${tag.value ?? ""}`).join("\n") || "—", { wide: true }],
  ];
}

function stepDetails(step: EmrStep): Detail[] {
  const failure: [string, string | null][] = [
    ["Failure reason", step.failureReason],
    ["Failure message", step.failureMessage],
    ["Failure log file", step.failureLogFile],
  ];
  return [
    ...failure.flatMap(([label, value]): Detail[] => (value ? [[label, value, { wide: true }]] : [])),
    ["Step ID", step.id],
    ["Jar", text(step.jar), { wide: true }],
    ["Main class", text(step.mainClass)],
    ["Arguments", step.args.join("\n") || "—", { wide: true }],
    ["Action on failure", text(step.actionOnFailure)],
    ["Created", formatTime(step.createdAt)],
    ["Ended", formatTime(step.endedAt)],
  ];
}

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
        <div class="segmented">
          <For each={STATE_FILTERS}>
            {(s) => <button class={stateFilter() === s ? "active" : ""} onClick={() => setStateFilter(s)}>{s}</button>}
          </For>
        </div>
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

function ClusterPane(props: {
  conn: () => Connection; id: string; name: string; tab: DetailTab; onTab: (tab: DetailTab) => void;
}) {
  // Only this request gives the log URI, so the header needs it for each tab.
  const detail = sparkQuery<EmrClusterDetail>(props.conn, "emr.cluster", () => ({ clusterId: props.id }));
  trackLoading(detail.loading);
  const logs = () => {
    const cluster = detail.data();
    return cluster && logFolder(cluster);
  };
  return (
    <div class="pane">
      <DetailHeader name={props.name} id={props.id}>
        <button onClick={() => copyOrReport(props.id)}><Copy size={13} /> Copy ID</button>
        <OpenLocation location={logs()} label="Open logs" />
      </DetailHeader>
      <Tabs tabs={DETAIL_TABS} active={props.tab} onSelect={props.onTab} />
      <Show when={props.tab === "Details"}><DetailsTab detail={detail} /></Show>
      <Show when={props.tab === "Steps"}><StepsTab conn={props.conn} clusterId={props.id} clusterLogs={logs()} /></Show>
      <Show when={props.tab === "Instances"}><InstancesTab conn={props.conn} clusterId={props.id} /></Show>
    </div>
  );
}

function DetailsTab(props: { detail: Query<EmrClusterDetail> }) {
  return (
    <>
      <Show when={props.detail.error()}>
        <div class="error-banner"><span class="msg">{props.detail.error()}</span><button onClick={props.detail.reload}>Retry</button></div>
      </Show>
      <Show when={props.detail.data()}>
        {(cluster) => <DetailGrid rows={clusterDetails(cluster())} />}
      </Show>
    </>
  );
}

function StepsTab(props: { conn: () => Connection; clusterId: string; clusterLogs: string | null | undefined }) {
  const [filter, setFilter] = createSignal("");
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  const list = emrPages<StepPage>(props.conn, "emr.steps", () => ({ clusterId: props.clusterId }));
  const steps = createMemo(() => (list.pages() ?? []).flatMap((page) => page.steps)
    .map((s) => ({ ...s, elapsed: elapsed(s.startedAt, s.endedAt, list.loadedAt()) })));
  const selected = createMemo(() => steps().find((s) => s.id === selectedId()) ?? null);
  forgetMissingRow({ list: list.pages, selectedId, row: selected, clear: () => setSelectedId(null) });
  return (
    <>
      <div class="toolbar">
        <FilterInput placeholder="Filter" label="Filter steps" value={filter()} onChange={setFilter} />
      </div>
      <PartialNote list={list} loaded={counted(steps().length, "step")} />
      <SplitPane
        direction="horizontal"
        persistKey={`emr-steps:${props.conn().id}`}
        defaultRatio={0.5}
        open={!!selected()}
        onClose={() => setSelectedId(null)}
        first={
          <DataTable
            tableKey={`emr-steps:${props.conn().id}`}
            data={steps()}
            columns={STEP_COLUMNS}
            rowKey={(s) => s.id}
            loading={list.loading()}
            error={list.error()}
            onRetry={list.retry}
            emptyText={list.hasMore() ? "No steps in the loaded pages" : "No steps"}
            noMatchText={list.hasMore() ? "No loaded steps match the filter" : undefined}
            filter={filter()}
            selectedKey={selectedId()}
            onSelect={(s) => setSelectedId(s.id)}
          />
        }
        second={
          <Show when={selected()}>
            {(step) => (
              <div class="pane">
                <DetailHeader name={text(step().name)}>
                  <OpenLocation
                    location={props.clusterLogs ? `${props.clusterLogs}steps/${step().id}/` : null}
                    label="Open step logs"
                  />
                </DetailHeader>
                <DetailGrid rows={stepDetails(step())} />
              </div>
            )}
          </Show>
        }
      />
    </>
  );
}

function InstancesTab(props: { conn: () => Connection; clusterId: string }) {
  const instances = sparkQuery<EmrInstances[]>(props.conn, "emr.instances", () => ({ clusterId: props.clusterId }));
  return (
    <DataTable
      tableKey={`emr-instances:${props.conn().id}`}
      data={instances.data() ?? []}
      columns={INSTANCE_COLUMNS}
      rowKey={(i) => i.id}
      loading={instances.loading()}
      error={instances.error()}
      onRetry={instances.reload}
      emptyText="No instances"
    />
  );
}
