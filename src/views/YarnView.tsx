import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import CircleStop from "lucide-solid/icons/circle-stop";
import ExternalLink from "lucide-solid/icons/external-link";
import { openLink } from "../links";
import DataTable, { type Col } from "../components/DataTable";
import { useMonitorActions } from "../components/MonitorActions";
import PopupMenu from "../components/PopupMenu";
import SplitPane from "../components/SplitPane";
import Tabs from "../components/Tabs";
import type { Connection } from "../connections/types";
import { formatBytes, formatDuration, formatTime } from "../format";
import { connExtras } from "../connections/params";
import { confirmDialog } from "../dialogs";
import { callSidecar } from "../sidecar";
import { reportError, reportInfo, reportSuccess, runTask } from "../status";
import { clearAppSelection, openConnectionTab, pendingAppSelection, requestAppSelection, state } from "../store";
import YarnLogs, { type YarnAttempt } from "./YarnLogs";
import { APPS_STALE_MS, invalidateConnection, sparkQuery } from "./spark/query";

const BYTES_PER_MB = 1024 * 1024;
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

const megabytes = (mb: number | null | undefined) => (mb == null ? null : mb * BYTES_PER_MB);
const percent = (value: number | null | undefined) => (value == null ? null : `${value.toFixed(1)} %`);
const count = (value: number | undefined) => (value == null || value < 0 ? null : value);

const APP_COLUMNS: Col<YarnApp>[] = [
  { id: "id", header: "ID", accessor: (a) => a.id, width: 230 },
  { id: "name", header: "Name", accessor: (a) => a.name, width: 220 },
  { id: "user", header: "User", accessor: (a) => a.user, width: 100 },
  { id: "queue", header: "Queue", accessor: (a) => a.queue, width: 110 },
  { id: "state", header: "State", kind: "status", accessor: (a) => a.state, width: 110 },
  { id: "finalStatus", header: "Final Status", kind: "status", accessor: (a) => a.finalStatus, width: 120 },
  { id: "progress", header: "Progress", kind: "progress", accessor: (a) => Math.round(a.progress), progressTotal: () => 100, width: 130 },
  { id: "startedTime", header: "Start Time", kind: "date", accessor: (a) => a.startedTime, width: 170 },
  { id: "elapsedTime", header: "Elapsed", kind: "duration", accessor: (a) => a.elapsedTime, width: 100 },
  { id: "applicationType", header: "Type", accessor: (a) => a.applicationType, width: 90 },
];

const NODE_COLUMNS: Col<YarnNode>[] = [
  { id: "id", header: "Node", accessor: (n) => n.id, width: 200 },
  { id: "state", header: "State", kind: "status", accessor: (n) => n.state, width: 110 },
  { id: "rack", header: "Rack", accessor: (n) => n.rack, width: 130 },
  { id: "http", header: "HTTP Address", accessor: (n) => n.nodeHTTPAddress, width: 160 },
  { id: "containers", header: "Containers", kind: "number", accessor: (n) => n.numContainers, width: 100 },
  { id: "memUsed", header: "Memory Used", kind: "bytes", accessor: (n) => megabytes(n.usedMemoryMB), width: 120 },
  { id: "memAvail", header: "Memory Available", kind: "bytes", accessor: (n) => megabytes(n.availMemoryMB), width: 140 },
  { id: "coresUsed", header: "VCores Used", kind: "number", accessor: (n) => n.usedVirtualCores, width: 110 },
  { id: "coresAvail", header: "VCores Available", kind: "number", accessor: (n) => n.availableVirtualCores, width: 130 },
  { id: "version", header: "Version", accessor: (n) => n.version, width: 90 },
  { id: "health", header: "Last Health Update", kind: "date", accessor: (n) => n.lastHealthUpdate, width: 170 },
];

const QUEUE_COLUMNS: Col<YarnQueue>[] = [
  { id: "path", header: "Queue", accessor: (q) => q.path, width: 260 },
  { id: "state", header: "State", kind: "status", accessor: (q) => q.state, width: 110 },
  { id: "capacity", header: "Capacity", accessor: (q) => percent(q.capacity), width: 100 },
  { id: "used", header: "Used", accessor: (q) => percent(q.usedCapacity), width: 100 },
  { id: "max", header: "Max Capacity", accessor: (q) => percent(q.maxCapacity), width: 120 },
  { id: "apps", header: "Applications", kind: "number", accessor: (q) => q.numApplications, width: 110 },
  { id: "memory", header: "Memory Used", kind: "bytes", accessor: (q) => megabytes(q.usedMemoryMB), width: 120 },
  { id: "cores", header: "VCores Used", kind: "number", accessor: (q) => q.usedVCores, width: 110 },
];

function appDetails(app: YarnApp): [string, string][] {
  const text = (value: unknown) => (value == null || value === "" ? "—" : String(value));
  return [
    ["Application ID", app.id],
    ["Name", text(app.name)],
    ["User", text(app.user)],
    ["Queue", text(app.queue)],
    ["Type", text(app.applicationType)],
    ["State", text(app.state)],
    ["Final Status", text(app.finalStatus)],
    ["Start Time", formatTime(app.startedTime || null)],
    ["Finish Time", formatTime(app.finishedTime || null)],
    ["Elapsed", formatDuration(app.elapsedTime)],
    ["Tracking URL", text(app.trackingUrl)],
    ["Application Master", text(app.amHostHttpAddress)],
    ["Running Containers", text(count(app.runningContainers))],
    ["Allocated Memory", formatBytes(megabytes(count(app.allocatedMB)))],
    ["Allocated VCores", text(count(app.allocatedVCores))],
    ["Memory Seconds", text(app.memorySeconds)],
    ["VCore Seconds", text(app.vcoreSeconds)],
    ["Diagnostics", text(app.diagnostics)],
  ];
}

function Attempts(props: { conn: () => Connection; appId: string }) {
  const attempts = sparkQuery<YarnAttempt[]>(
    props.conn, "yarn.application.attempts", () => ({ appId: props.appId }), APPS_STALE_MS);
  const columns: Col<YarnAttempt>[] = [
    { id: "id", header: "Attempt", kind: "number", accessor: (a) => a.id, width: 80 },
    { id: "node", header: "Node", accessor: (a) => a.nodeId, width: 220 },
    { id: "start", header: "Start Time", kind: "date", accessor: (a) => a.startTime || null, width: 170 },
    { id: "finish", header: "Finish Time", kind: "date", accessor: (a) => a.finishedTime || null, width: 170 },
    { id: "logs", header: "Logs", kind: "link", accessor: (a) => (a.logsLink ? "Open logs" : null), width: 110 },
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
      onSelect={(a) => { if (a.logsLink) void openLink(a.logsLink); }}
      hideChooser
    />
  );
}

function OpenInSpark(props: { appId: string }) {
  const [menuAt, setMenuAt] = createSignal<{ x: number; y: number } | null>(null);
  const servers = createMemo(() => state.connections.filter((c) => c.type === "spark-history" && c.enabled !== false));

  function openIn(server: Connection) {
    requestAppSelection(server.id, props.appId);
    openConnectionTab(server);
  }

  function open(button: HTMLElement) {
    if (servers().length === 1) { openIn(servers()[0]); return; }
    const { left, bottom } = button.getBoundingClientRect();
    setMenuAt({ x: left, y: bottom + 2 });
  }

  return (
    <Show when={servers().length > 0}>
      <button onClick={(e) => open(e.currentTarget)}>Open in Spark</button>
      <Show when={menuAt()}>
        {(at) => (
          <PopupMenu
            x={at().x} y={at().y}
            onClose={() => setMenuAt(null)}
            items={servers().map((server) => ({ label: server.name, onClick: () => openIn(server) }))}
          />
        )}
      </Show>
    </Show>
  );
}

export default function YarnView(props: { conn: Connection; tabKey: string }) {
  const conn = () => props.conn;
  const [tab, setTab] = createSignal<Tab>("Applications");
  const [detailTab, setDetailTab] = createSignal<DetailTab>("Details");
  const [filter, setFilter] = createSignal("");
  const [stateFilter, setStateFilter] = createSignal<AppStateFilter>("All");
  const [selectedId, setSelectedId] = createSignal<string | null>(null);

  const apps = sparkQuery<YarnApp[]>(conn, "yarn.applications", () => ({}), APPS_STALE_MS);
  const metrics = sparkQuery<YarnMetrics>(conn, "yarn.metrics", () => ({}), APPS_STALE_MS);
  const nodes = sparkQuery<YarnNode[]>(conn, "yarn.nodes", () => ({}), APPS_STALE_MS, () => tab() === "Nodes");
  const scheduler = sparkQuery<{ queues: YarnQueue[] }>(conn, "yarn.scheduler", () => ({}), APPS_STALE_MS, () => tab() === "Queues");
  const shownApps = createMemo(() => (apps.data() ?? []).filter((a) => inState(a, stateFilter())));
  const selected = createMemo(() => (apps.data() ?? []).find((a) => a.id === selectedId()) ?? null);

  createEffect(() => {
    const want = pendingAppSelection(conn().id);
    if (!want || apps.loading()) return;
    const list = apps.data();
    clearAppSelection(conn().id);
    // The table shows the error of a list that did not load.
    if (!list) return;
    if (!list.some((a) => a.id === want)) {
      reportInfo(`YARN does not list application ${want}.`);
      return;
    }
    setStateFilter("All");
    setTab("Applications");
    setFilter("");
    setSelectedId(want);
  });

  const summary = createMemo<[string, string][]>(() => {
    const m = metrics.data();
    if (!m) return [];
    return [
      ["Running apps", String(m.appsRunning ?? 0)],
      ["Pending apps", String(m.appsPending ?? 0)],
      ["Memory", `${formatBytes(megabytes(m.allocatedMB))} / ${formatBytes(megabytes(m.totalMB))}`],
      ["VCores", `${m.allocatedVirtualCores ?? 0} / ${m.totalVirtualCores ?? 0}`],
      ["Containers", String(m.containersAllocated ?? 0)],
      ["Nodes", `${m.activeNodes ?? 0} / ${m.totalNodes ?? 0}`],
    ];
  });

  function refresh() {
    invalidateConnection(conn().id);
  }

  async function stopApp(app: YarnApp) {
    const confirmed = await confirmDialog({
      title: `Stop "${app.name || app.id}"?`,
      message: `YARN stops ${app.id} and all its containers. You cannot undo this.`,
      confirmLabel: "Stop application",
      danger: true,
    });
    if (!confirmed) return;
    try {
      await runTask(`Stopping ${app.id}…`, () => callSidecar(
        "yarn.application.kill", { baseUrl: conn().url, ...connExtras(conn()), appId: app.id }, conn().id));
      reportSuccess(`YARN accepted the request to stop ${app.id}`);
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
      <Show when={summary().length > 0}>
        <div class="summary-strip">
          <For each={summary()}>
            {([label, value]) => (
              <div class="metric"><div class="value">{value}</div><div class="label">{label}</div></div>
            )}
          </For>
        </div>
      </Show>
      <Tabs tabs={TABS} active={tab()} onSelect={setTab} badge={(t) => (
        <Show when={t === "Applications" && apps.data()}>
          {(list) => <span class="subtab-count">{list().length}</span>}
        </Show>
      )} />
      <Show when={tab() === "Applications"}>
        <div class="toolbar">
          <input placeholder="Filter" value={filter()} onInput={(e) => setFilter(e.currentTarget.value)} />
          <div class="segmented">
            <For each={APP_STATES}>
              {(s) => <button class={stateFilter() === s ? "active" : ""} onClick={() => setStateFilter(s)}>{s}</button>}
            </For>
          </div>
        </div>
        <SplitPane
          direction="vertical"
          persistKey={`yarn-apps:${conn().id}`}
          defaultRatio={0.55}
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
            />
          }
          second={
            <Show when={selected()} fallback={<div class="nothing">Select an application to see its details</div>}>
              {(app) => (
                <div class="pane">
                  <div class="detail-header">
                    <span class="app-name">{app().name ?? app().id}</span>
                    <span class="app-id">{app().id}</span>
                    <span class="detail-actions">
                      <Show when={isSpark(app())}><OpenInSpark appId={app().id} /></Show>
                      <Show when={app().trackingUrl}>
                        {(url) => <button onClick={() => void openLink(url())}><ExternalLink size={13} /> Open tracking URL</button>}
                      </Show>
                      <Show when={isActive(app())}>
                        <button class="danger" onClick={() => void stopApp(app())}><CircleStop size={13} /> Stop</button>
                      </Show>
                    </span>
                  </div>
                  <Tabs tabs={DETAIL_TABS} active={detailTab()} onSelect={setDetailTab} />
                  <Show when={detailTab() === "Attempts"}><Attempts conn={conn} appId={app().id} /></Show>
                  <Show when={detailTab() === "Logs"}>
                    <YarnLogs conn={conn} appId={app().id} active={isActive(app())} />
                  </Show>
                  <Show when={detailTab() === "Details"}>
                    <div class="kv-grid" style={{ flex: 1 }}>
                      <table>
                        <For each={appDetails(app())}>
                          {([k, v]) => <tr><td class="k">{k}</td><td title={v}>{v}</td></tr>}
                        </For>
                      </table>
                    </div>
                  </Show>
                </div>
              )}
            </Show>
          }
        />
      </Show>
      <Show when={tab() === "Nodes"}>
        <DataTable
          tableKey={`yarn-nodes:${conn().id}`}
          data={nodes.data() ?? []}
          columns={NODE_COLUMNS}
          rowKey={(n) => n.id}
          loading={nodes.loading()}
          error={nodes.error()}
          onRetry={nodes.reload}
          emptyText="No nodes"
        />
      </Show>
      <Show when={tab() === "Queues"}>
        <DataTable
          tableKey={`yarn-queues:${conn().id}`}
          data={scheduler.data()?.queues ?? []}
          columns={QUEUE_COLUMNS}
          rowKey={(q) => q.path}
          loading={scheduler.loading()}
          error={scheduler.error()}
          onRetry={scheduler.reload}
          emptyText="No queues"
        />
      </Show>
    </div>
  );
}
