import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import CircleStop from "lucide-solid/icons/circle-stop";
import ExternalLink from "lucide-solid/icons/external-link";
import X from "lucide-solid/icons/x";
import { openLink } from "../links";
import FilterInput from "../components/FilterInput";
import DataTable, { usageColumn, type Col } from "../components/DataTable";
import DetailGrid, { type Detail } from "../components/DetailGrid";
import { useMonitorActions } from "../components/MonitorActions";
import OpenInSpark from "../components/OpenInSpark";
import DetailHeader from "../components/DetailHeader";
import SplitPane from "../components/SplitPane";
import SummaryStrip, { type Metric } from "../components/SummaryStrip";
import Tabs from "../components/Tabs";
import type { Connection } from "../connections/types";
import { formatBytes, formatDuration, formatTime, formatUsage } from "../format";
import { connExtras } from "../connections/params";
import { confirmDialog } from "../dialogs";
import { callSidecar } from "../sidecar";
import { reportError, reportSuccess, runTask } from "../status";
import { followAppSelection } from "./appSelection";
import { followStop } from "./followStop";
import YarnMoveDialog from "./YarnMoveDialog";
import YarnLogs, { type YarnAttempt } from "./YarnLogs";
import { forgetMissingRow } from "./missingRow";
import { createServerSignal } from "./serverSignal";
import { APPS_STALE_MS, invalidateConnection, sparkQuery } from "./spark/query";

const BYTES_PER_MB = 1024 * 1024;
// The used capacity of a queue is over this value when the queue borrows from other queues.
const FULL_PERCENT = 100;
const TABS = ["Applications", "Nodes", "Queues"] as const;
type Tab = (typeof TABS)[number];
const DETAIL_TABS = ["Details", "Logs", "Attempts"] as const;
type DetailTab = (typeof DETAIL_TABS)[number];

const APP_STATES = ["All", "Active", "Finished", "Failed"] as const;
type AppStateFilter = (typeof APP_STATES)[number];
const SPARK_TYPE = "SPARK";
const ENDED_STATES = new Set(["FINISHED", "FAILED", "KILLED"]);

const isActive = (app: YarnApp) => !ENDED_STATES.has(app.state ?? "");
const isSpark = (app: YarnApp) => app.applicationType?.toUpperCase() === SPARK_TYPE;

function inState(app: YarnApp, filter: AppStateFilter): boolean {
  if (filter === "All") return true;
  if (filter === "Active") return isActive(app);
  // An application can end normally and report a failure in its final status.
  const failed = [app.state, app.finalStatus].some((s) => s === "FAILED" || s === "KILLED");
  return !isActive(app) && failed === (filter === "Failed");
}

interface YarnApp {
  id: string;
  name?: string | null;
  user?: string | null;
  queue?: string | null;
  state?: string | null;
  finalStatus?: string | null;
  progress: number;
  startedTime: number;
  finishedTime?: number;
  elapsedTime: number;
  applicationType?: string | null;
  trackingUrl?: string | null;
  diagnostics?: string | null;
  amHostHttpAddress?: string | null;
  allocatedMB?: number;
  allocatedVCores?: number;
  runningContainers?: number;
  memorySeconds?: number;
  vcoreSeconds?: number;
}

interface YarnMetrics {
  appsRunning?: number;
  appsPending?: number;
  appsCompleted?: number;
  appsFailed?: number;
  allocatedMB?: number;
  totalMB?: number;
  allocatedVirtualCores?: number;
  totalVirtualCores?: number;
  containersAllocated?: number;
  activeNodes?: number;
  totalNodes?: number;
  unhealthyNodes?: number;
  lostNodes?: number;
}

interface YarnNode {
  id: string;
  state?: string;
  rack?: string;
  nodeHTTPAddress?: string;
  numContainers?: number;
  usedMemoryMB?: number;
  availMemoryMB?: number;
  usedVirtualCores?: number;
  availableVirtualCores?: number;
  version?: string;
  lastHealthUpdate?: number;
  healthReport?: string;
}

interface YarnQueue {
  path: string;
  state?: string | null;
  capacity?: number | null;
  usedCapacity?: number | null;
  maxCapacity?: number | null;
  numApplications?: number | null;
  usedMemoryMB?: number | null;
  usedVCores?: number | null;
}

interface PickedQueue { path: string; names: Set<string> }

/** The applications give the full path of their queue, or only its last part in old versions of YARN. */
function pickQueue(path: string, queues: YarnQueue[]): PickedQueue {
  const inside = queues.map((q) => q.path).filter((p) => p === path || p.startsWith(`${path}.`));
  return { path, names: new Set(inside.flatMap((p) => [p, p.slice(p.lastIndexOf(".") + 1)])) };
}

const megabytes = (mb: number | null | undefined) => (mb == null ? null : mb * BYTES_PER_MB);
const percent = (value: number | null | undefined) => (value == null ? null : `${value.toFixed(1)} %`);
const count = (value: number | undefined) => (value == null || value < 0 ? null : value);

const nodeTotal = (used: number | undefined, available: number | undefined) =>
  (used == null || available == null ? null : used + available);
const nodeMemory = (n: YarnNode) => ({
  used: megabytes(n.usedMemoryMB), total: megabytes(nodeTotal(n.usedMemoryMB, n.availMemoryMB)),
});
const nodeCores = (n: YarnNode) => ({
  used: n.usedVirtualCores, total: nodeTotal(n.usedVirtualCores, n.availableVirtualCores),
});

const nodeProblem = (label: string, nodes: number | undefined): Metric[] =>
  (nodes ? [{ label, value: String(nodes), tone: "error" }] : []);

const APP_COLUMNS: Col<YarnApp>[] = [
  { id: "id", header: "ID", accessor: (a) => a.id, width: 240 },
  { id: "name", header: "Name", accessor: (a) => a.name, width: 170, flexible: true },
  { id: "user", header: "User", accessor: (a) => a.user, width: 80 },
  { id: "queue", header: "Queue", accessor: (a) => a.queue, width: 100 },
  { id: "state", header: "State", kind: "status", accessor: (a) => a.state, width: 110 },
  { id: "finalStatus", header: "Final status", kind: "status", accessor: (a) => a.finalStatus, width: 120 },
  { id: "progress", header: "Progress", kind: "progress", accessor: (a) => Math.round(a.progress), width: 120 },
  { id: "startedTime", header: "Start time", kind: "date", accessor: (a) => a.startedTime, width: 170 },
  { id: "elapsedTime", header: "Elapsed", kind: "duration", accessor: (a) => a.elapsedTime, width: 100 },
  { id: "applicationType", header: "Type", accessor: (a) => a.applicationType, width: 90 },
];

/** A node or a queue that runs is healthy. It has no end to wait for, as an application has. */
const serviceTone = ({ state }: { state?: string | null }) => (state === "RUNNING" ? "success" : undefined);

const NODE_COLUMNS: Col<YarnNode>[] = [
  { id: "id", header: "Node", accessor: (n) => n.id, width: 132 },
  { id: "state", header: "State", kind: "status", accessor: (n) => n.state, tone: serviceTone, width: 110 },
  { id: "containers", header: "Containers", kind: "count", accessor: (n) => n.numContainers, width: 85 },
  usageColumn("memUsed", "Memory used", 185, nodeMemory, formatBytes),
  usageColumn("coresUsed", "VCores used", 125, nodeCores),
  { id: "rack", header: "Rack", accessor: (n) => n.rack, width: 130 },
  { id: "http", header: "HTTP address", kind: "link", accessor: (n) => n.nodeHTTPAddress, href: (n) => n.nodeHTTPAddress, width: 160 },
  { id: "version", header: "Version", accessor: (n) => n.version, width: 90 },
  { id: "health", header: "Last health update", kind: "date", accessor: (n) => n.lastHealthUpdate, width: 170 },
  { id: "healthReport", header: "Health report", accessor: (n) => n.healthReport, width: 260 },
];

const QUEUE_COLUMNS: Col<YarnQueue>[] = [
  { id: "path", header: "Queue", accessor: (q) => q.path, width: 185 },
  { id: "state", header: "State", kind: "status", accessor: (q) => q.state, tone: serviceTone, width: 110 },
  { id: "capacity", header: "Capacity", accessor: (q) => percent(q.capacity), width: 85 },
  {
    id: "used", header: "Used", kind: "usage", accessor: (q) => percent(q.usedCapacity),
    usage: (q) => ({ used: q.usedCapacity, total: FULL_PERCENT }), width: 140,
  },
  { id: "max", header: "Max capacity", accessor: (q) => percent(q.maxCapacity), width: 105 },
  { id: "apps", header: "Applications", kind: "count", accessor: (q) => q.numApplications, width: 95 },
  { id: "memory", header: "Memory used", kind: "bytes", accessor: (q) => megabytes(q.usedMemoryMB), width: 100 },
  { id: "cores", header: "VCores used", kind: "number", accessor: (q) => q.usedVCores, width: 95 },
];

function appDetails(app: YarnApp): Detail[] {
  const text = (value: unknown) => (value == null || value === "" ? "—" : String(value));
  // The diagnostics tell why an application waits or failed.
  const diagnostics: Detail[] = app.diagnostics?.trim() ? [["Diagnostics", app.diagnostics.trim(), { wide: true }]] : [];
  return [
    ...diagnostics,
    ["Application ID", app.id],
    ["Name", text(app.name)],
    ["User", text(app.user)],
    ["Queue", text(app.queue)],
    ["Type", text(app.applicationType)],
    ["State", text(app.state), { status: true }],
    ["Final status", text(app.finalStatus), { status: true }],
    ["Start time", formatTime(app.startedTime || null)],
    ["Finish time", formatTime(app.finishedTime || null)],
    ["Elapsed", formatDuration(app.elapsedTime)],
    ["Tracking URL", text(app.trackingUrl), { wide: true }],
    ["Application master", text(app.amHostHttpAddress)],
    ["Running containers", text(count(app.runningContainers))],
    ["Allocated memory", formatBytes(megabytes(count(app.allocatedMB)))],
    ["Allocated VCores", text(count(app.allocatedVCores))],
    ["Memory use (MB-seconds)", text(app.memorySeconds)],
    ["CPU use (VCore-seconds)", text(app.vcoreSeconds)],
  ];
}

function Attempts(props: { conn: () => Connection; appId: string }) {
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  const attempts = sparkQuery<YarnAttempt[]>(
    props.conn, "yarn.application.attempts", () => ({ appId: props.appId }), APPS_STALE_MS);
  const columns: Col<YarnAttempt>[] = [
    { id: "id", header: "Attempt", kind: "number", accessor: (a) => a.id, width: 80 },
    { id: "node", header: "Node", accessor: (a) => a.nodeId || null, width: 220 },
    { id: "start", header: "Start time", kind: "date", accessor: (a) => a.startTime || null, width: 170 },
    { id: "finish", header: "Finish time", kind: "date", accessor: (a) => a.finishedTime || null, width: 170 },
    { id: "logs", header: "Logs", kind: "link", accessor: (a) => (a.logsLink ? "Open logs" : null), href: (a) => a.logsLink, width: 110 },
  ];
  return (
    <DataTable
      tableKey={`yarn-attempts:${props.conn().id}`}
      data={attempts.data() ?? []}
      columns={columns}
      rowKey={(a) => String(a.id)}
      loading={attempts.loading()}
      error={attempts.error()}
      onRetry={attempts.reload}
      emptyText="YARN has no attempts for this application"
      selectedKey={selectedId()}
      onSelect={(a) => setSelectedId(String(a.id))}
      hideChooser
    />
  );
}

export default function YarnView(props: { conn: Connection; tabKey: string }) {
  const conn = () => props.conn;
  const [tab, setTab] = createSignal<Tab>("Applications");
  const [detailTab, setDetailTab] = createSignal<DetailTab>("Details");
  const [filter, setFilter] = createSignal("");
  const [nodeFilter, setNodeFilter] = createSignal("");
  const [queueFilter, setQueueFilter] = createSignal("");
  const [queue, setQueue] = createServerSignal<PickedQueue | null>(conn, null);
  const [stateFilter, setStateFilter] = createSignal<AppStateFilter>("All");
  const [selectedId, setSelectedId] = createServerSignal<string | null>(conn, null);
  const [moved, setMoved] = createServerSignal<YarnApp | null>(conn, null);

  const apps = sparkQuery<YarnApp[]>(conn, "yarn.applications", () => ({}), APPS_STALE_MS);
  const metrics = sparkQuery<YarnMetrics>(conn, "yarn.metrics", () => ({}), APPS_STALE_MS);
  const nodes = sparkQuery<YarnNode[]>(conn, "yarn.nodes", () => ({}), APPS_STALE_MS, () => tab() === "Nodes");
  const scheduler = sparkQuery<{ queues: YarnQueue[] }>(conn, "yarn.scheduler", () => ({}), APPS_STALE_MS, () => tab() === "Queues");
  const shownApps = createMemo(() => (apps.data() ?? []).filter((a) =>
    inState(a, stateFilter()) && (!queue() || queue()!.names.has(a.queue ?? ""))));
  const selected = createMemo(() => (apps.data() ?? []).find((a) => a.id === selectedId()) ?? null);
  forgetMissingRow({ list: apps.data, selectedId, row: selected, clear: () => setSelectedId(null) });

  followAppSelection({
    connId: () => conn().id,
    query: apps,
    applications: (list) => list,
    service: "YARN",
    select: (id) => {
      setStateFilter("All");
      setTab("Applications");
      setFilter("");
      setQueue(null);
      setSelectedId(id);
    },
  });

  const summary = createMemo<Metric[]>(() => {
    const m = metrics.data();
    if (!m) return [];
    return [
      { label: "Running apps", value: String(m.appsRunning ?? 0) },
      { label: "Pending apps", value: String(m.appsPending ?? 0) },
      {
        label: "Memory", value: formatUsage(megabytes(m.allocatedMB), megabytes(m.totalMB), formatBytes) ?? "—",
        used: megabytes(m.allocatedMB), total: megabytes(m.totalMB),
      },
      {
        label: "VCores", value: `${m.allocatedVirtualCores ?? 0} / ${m.totalVirtualCores ?? 0}`,
        used: m.allocatedVirtualCores, total: m.totalVirtualCores,
      },
      { label: "Containers", value: String(m.containersAllocated ?? 0) },
      { label: "Nodes", value: `${m.activeNodes ?? 0} / ${m.totalNodes ?? 0}` },
      ...nodeProblem("Unhealthy nodes", m.unhealthyNodes),
      ...nodeProblem("Lost nodes", m.lostNodes),
    ];
  });

  function showApplications(path: string) {
    setQueue(pickQueue(path, scheduler.data()?.queues ?? []));
    setStateFilter("All");
    setFilter("");
    setTab("Applications");
  }

  function openLogs(appId: string) {
    setSelectedId(appId);
    setDetailTab("Logs");
  }

  function refresh() {
    invalidateConnection(conn().id);
  }

  const removed = new AbortController();
  onCleanup(() => removed.abort());

  async function stopApp(app: YarnApp) {
    const confirmed = await confirmDialog({
      title: `Stop "${app.name || app.id}"?`,
      message: `YARN stops ${app.id} and all its containers. You cannot undo this.`,
      confirmLabel: "Stop application",
      danger: true,
    });
    if (!confirmed) return;
    const stoppedOn = conn();
    try {
      await runTask(`Stopping ${app.id}…`, () => callSidecar(
        "yarn.application.kill", { baseUrl: stoppedOn.url, ...connExtras(stoppedOn), appId: app.id }, stoppedOn.id));
      reportSuccess(`YARN accepted the request to stop ${app.id}`);
      void followStop({
        conn, stoppedOn, signal: removed.signal,
        isActive: () => (apps.data() ?? []).some((a) => a.id === app.id && isActive(a)),
      });
    } catch (e) {
      reportError(e);
    }
    refresh();
  }

  useMonitorActions(props.tabKey, () => conn().id, () => `${(conn().url ?? "").replace(/\/+$/, "")}/cluster`);

  return (
    <div class="editor">
      <Show when={metrics.error()}>
        <div class="error-banner"><span class="msg">{metrics.error()}</span><button onClick={metrics.reload}>Retry</button></div>
      </Show>
      <Show when={summary().length > 0}><SummaryStrip metrics={summary()} /></Show>
      <Tabs tabs={TABS} active={tab()} onSelect={setTab} badge={(t) => (
        <Show when={t === "Applications" && apps.data()}>
          {(list) => <span class="subtab-count">{list().length}</span>}
        </Show>
      )} />
      <Show when={tab() === "Applications"}>
        <div class="toolbar">
          <FilterInput placeholder="Filter" value={filter()} onChange={setFilter} />
          <div class="segmented">
            <For each={APP_STATES}>
              {(s) => <button class={stateFilter() === s ? "active" : ""} onClick={() => setStateFilter(s)}>{s}</button>}
            </For>
          </div>
          <Show when={queue()}>
            {(picked) => (
              <button title="Show the applications of all queues" onClick={() => setQueue(null)}>
                Queue: {picked().path} <X size={13} />
              </button>
            )}
          </Show>
        </div>
        <SplitPane
          direction="vertical"
          persistKey={`yarn-apps:${conn().id}`}
          defaultRatio={0.55}
          open={!!selected()}
          onClose={() => setSelectedId(null)}
          first={
            <DataTable
              tableKey={`yarn-apps:${conn().id}`}
              data={shownApps()}
              columns={APP_COLUMNS}
              initialSorting={[{ id: "startedTime", desc: true }]}
              rowKey={(a) => a.id}
              loading={apps.loading()}
              error={apps.error()}
              onRetry={refresh}
              emptyText="No applications"
              filter={filter()}
              selectedKey={selectedId()}
              onSelect={(a) => setSelectedId(a.id)}
              rowMenu={(a) => [
                { label: "Open Logs", onClick: () => openLogs(a.id) },
                { label: "Open Tracking URL", disabled: !a.trackingUrl, onClick: () => void openLink(a.trackingUrl!) },
                { label: "Move to Queue…", disabled: !isActive(a), onClick: () => setMoved(a) },
                { label: "Stop Application…", danger: true, disabled: !isActive(a), onClick: () => void stopApp(a) },
              ]}
            />
          }
          second={
            <Show when={selected()}>
              {(app) => (
                <div class="pane">
                  <DetailHeader name={app().name ?? app().id} id={app().id}>
                    <Show when={isSpark(app())}><OpenInSpark appId={app().id} /></Show>
                    <Show when={app().trackingUrl}>
                      {(url) => <button onClick={() => void openLink(url())}><ExternalLink size={13} /> Open tracking URL</button>}
                    </Show>
                    <Show when={isActive(app())}>
                      <button class="danger" onClick={() => void stopApp(app())}><CircleStop size={13} /> Stop</button>
                    </Show>
                  </DetailHeader>
                  <Tabs tabs={DETAIL_TABS} active={detailTab()} onSelect={setDetailTab} />
                  <Show when={detailTab() === "Attempts"}><Attempts conn={conn} appId={app().id} /></Show>
                  <Show when={detailTab() === "Logs"}>
                    <YarnLogs conn={conn} appId={app().id} active={isActive(app())} />
                  </Show>
                  <Show when={detailTab() === "Details"}><DetailGrid rows={appDetails(app())} /></Show>
                </div>
              )}
            </Show>
          }
        />
      </Show>
      <Show when={tab() === "Nodes"}>
        <div class="toolbar">
          <FilterInput placeholder="Filter" label="Filter nodes" value={nodeFilter()} onChange={setNodeFilter} />
        </div>
        <DataTable
          tableKey={`yarn-nodes:${conn().id}`}
          data={nodes.data() ?? []}
          columns={NODE_COLUMNS}
          rowKey={(n) => n.id}
          loading={nodes.loading()}
          error={nodes.error()}
          onRetry={nodes.reload}
          emptyText="No nodes"
          filter={nodeFilter()}
        />
      </Show>
      <Show when={tab() === "Queues"}>
        <div class="toolbar">
          <FilterInput placeholder="Filter" label="Filter queues" value={queueFilter()} onChange={setQueueFilter} />
        </div>
        <DataTable
          tableKey={`yarn-queues:${conn().id}`}
          data={scheduler.data()?.queues ?? []}
          columns={QUEUE_COLUMNS}
          rowKey={(q) => q.path}
          loading={scheduler.loading()}
          error={scheduler.error()}
          onRetry={scheduler.reload}
          emptyText="No queues"
          filter={queueFilter()}
          onOpen={(q) => showApplications(q.path)}
          rowMenu={(q) => [{ label: "Show Applications", onClick: () => showApplications(q.path) }]}
        />
      </Show>
      <Show when={moved()}>
        {(application) => <YarnMoveDialog conn={conn()} app={application()} onClose={() => setMoved(null)} />}
      </Show>
    </div>
  );
}
