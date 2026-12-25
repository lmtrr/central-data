import { createMemo, createSignal, For, onCleanup, Show, type JSX } from "solid-js";
import CircleStop from "lucide-solid/icons/circle-stop";
import FilterInput from "../components/FilterInput";
import DataTable, { usageColumn, type Col } from "../components/DataTable";
import { useMonitorActions } from "../components/MonitorActions";
import OpenInSpark from "../components/OpenInSpark";
import SummaryStrip, { type Metric } from "../components/SummaryStrip";
import Tabs from "../components/Tabs";
import { connExtras } from "../connections/params";
import type { Connection } from "../connections/types";
import { confirmDialog } from "../dialogs";
import { formatBytes, formatUsage, statusLabel, statusTone } from "../format";
import { callSidecar } from "../sidecar";
import { reportError, reportSuccess, runTask } from "../status";
import { followAppSelection } from "./appSelection";
import { followStop } from "./followStop";
import { createServerSignal } from "./serverSignal";
import { APPS_STALE_MS, invalidateConnection, sparkQuery } from "./spark/query";

const BYTES_PER_MB = 1024 * 1024;
const TABS = ["Applications", "Drivers", "Workers"] as const;
type Tab = (typeof TABS)[number];
const APP_STATES = ["All", "Active", "Finished", "Failed"] as const;
type AppStateFilter = (typeof APP_STATES)[number];

interface MasterApplication {
  id: string;
  active: boolean;
  name: string | null;
  user: string | null;
  state: string | null;
  cores: number | null;
  memoryPerExecutorMB: number | null;
  startTime: number | null;
  duration: number | null;
}

interface MasterDriver {
  id: string;
  active: boolean;
  mainClass: string | null;
  state: string | null;
  cores: number | null;
  memoryMB: number | null;
  worker: string | null;
  startTime: number | null;
}

interface MasterWorker {
  id: string;
  host: string | null;
  port: number | null;
  webUiAddress: string | null;
  state: string | null;
  cores: number | null;
  coresUsed: number | null;
  memoryMB: number | null;
  memoryUsedMB: number | null;
  lastHeartbeat: number | null;
}

interface MasterState {
  status: string | null;
  aliveWorkers: number | null;
  cores: number | null;
  coresUsed: number | null;
  memoryMB: number | null;
  memoryUsedMB: number | null;
  workers: MasterWorker[];
  applications: MasterApplication[];
  drivers: MasterDriver[];
}

interface StopRequest { kind: "application" | "driver"; id: string; name: string; method: string; params: Record<string, string> }

const megabytes = (mb: number | null) => (mb == null ? null : mb * BYTES_PER_MB);
const memoryUsage = (o: { memoryMB: number | null; memoryUsedMB: number | null }) =>
  ({ used: megabytes(o.memoryUsedMB), total: megabytes(o.memoryMB) });

function inState(app: MasterApplication, filter: AppStateFilter): boolean {
  if (filter === "All") return true;
  if (filter === "Active") return app.active;
  const failed = app.state === "FAILED" || app.state === "KILLED";
  return !app.active && failed === (filter === "Failed");
}

const APP_COLUMNS: Col<MasterApplication>[] = [
  { id: "id", header: "ID", accessor: (a) => a.id, width: 210 },
  { id: "name", header: "Name", accessor: (a) => a.name, width: 155, flexible: true },
  { id: "user", header: "User", accessor: (a) => a.user, width: 80 },
  { id: "state", header: "State", kind: "status", accessor: (a) => a.state, width: 120 },
  { id: "cores", header: "Cores", kind: "number", accessor: (a) => a.cores, width: 65 },
  { id: "memory", header: "Memory per executor", kind: "bytes", accessor: (a) => megabytes(a.memoryPerExecutorMB), width: 140 },
  { id: "startTime", header: "Start time", kind: "date", accessor: (a) => a.startTime, width: 155 },
  { id: "duration", header: "Duration", kind: "duration", accessor: (a) => a.duration, width: 110 },
];

const DRIVER_COLUMNS: Col<MasterDriver>[] = [
  { id: "id", header: "ID", accessor: (d) => d.id, width: 250 },
  { id: "mainClass", header: "Main class", accessor: (d) => d.mainClass, width: 280 },
  { id: "state", header: "State", kind: "status", accessor: (d) => d.state, width: 120 },
  { id: "cores", header: "Cores", kind: "number", accessor: (d) => d.cores, width: 80 },
  { id: "memory", header: "Memory", kind: "bytes", accessor: (d) => megabytes(d.memoryMB), width: 110 },
  { id: "worker", header: "Worker", accessor: (d) => d.worker, width: 320 },
  { id: "submitted", header: "Submitted", kind: "date", accessor: (d) => d.startTime, width: 170 },
];

const WORKER_COLUMNS: Col<MasterWorker>[] = [
  { id: "id", header: "ID", accessor: (w) => w.id, width: 320 },
  { id: "host", header: "Host", accessor: (w) => [w.host, w.port].filter((part) => part != null).join(":"), width: 180 },
  { id: "state", header: "State", kind: "status", accessor: (w) => w.state, width: 140 },
  // An application takes all cores by default, so a full worker is normal.
  { ...usageColumn<MasterWorker>("cores", "Cores used", 140, (w) => ({ used: w.coresUsed, total: w.cores })), neutral: true },
  { ...usageColumn<MasterWorker>("memory", "Memory used", 210, memoryUsage, formatBytes), neutral: true },
  { id: "heartbeat", header: "Last heartbeat", kind: "date", accessor: (w) => w.lastHeartbeat, width: 170 },
  { id: "webUi", header: "Web UI", kind: "link", accessor: (w) => (w.webUiAddress ? "Open web UI" : null), href: (w) => w.webUiAddress, width: 110 },
];

/** The application or the driver can end by itself before the master stops it. */
function stopResult(id: string, state: string | null): string {
  if (state === "KILLED") return `The Spark master stopped ${id}`;
  return state ? `${id} ended with the state ${statusLabel(state)}` : `${id} ended`;
}

function SelectionHeader(props: { id: string; name: string; onStop?: () => void; children?: JSX.Element }) {
  return (
    <div class="detail-header below-table">
      <span class="app-name">{props.name}</span>
      <span class="app-id">{props.id}</span>
      <span class="detail-actions">
        {props.children}
        <Show when={props.onStop}>
          <button class="danger" onClick={() => props.onStop?.()}><CircleStop size={13} /> Stop</button>
        </Show>
      </span>
    </div>
  );
}

export default function SparkMasterView(props: { conn: Connection; tabKey: string }) {
  const conn = () => props.conn;
  const [tab, setTab] = createSignal<Tab>("Applications");
  const [filter, setFilter] = createSignal("");
  const [driverFilter, setDriverFilter] = createSignal("");
  const [workerFilter, setWorkerFilter] = createSignal("");
  const [stateFilter, setStateFilter] = createSignal<AppStateFilter>("All");
  const [selectedAppId, setSelectedAppId] = createServerSignal<string | null>(conn, null);
  const [selectedDriverId, setSelectedDriverId] = createServerSignal<string | null>(conn, null);
  const [selectedWorkerId, setSelectedWorkerId] = createServerSignal<string | null>(conn, null);

  const master = sparkQuery<MasterState>(conn, "sparkMaster.state", () => ({}), APPS_STALE_MS);
  const applications = () => master.data()?.applications ?? [];
  const drivers = () => master.data()?.drivers ?? [];
  const shownApps = createMemo(() => applications().filter((a) => inState(a, stateFilter())));
  const selectedApp = createMemo(() => applications().find((a) => a.id === selectedAppId()));
  const selectedDriver = createMemo(() => drivers().find((d) => d.id === selectedDriverId()));
  followAppSelection({
    connId: () => conn().id,
    query: master,
    applications: (data) => data.applications,
    service: "The Spark master",
    select: (id) => {
      setStateFilter("All");
      setTab("Applications");
      setFilter("");
      setSelectedAppId(id);
    },
  });
  useMonitorActions(props.tabKey, () => conn().id, () => conn().url ?? "");

  const summary = createMemo<Metric[]>(() => {
    const m = master.data();
    if (!m) return [];
    const memory = memoryUsage(m);
    return [
      { label: "Workers alive", value: String(m.aliveWorkers ?? 0) },
      { label: "Cores", value: `${m.coresUsed ?? 0} / ${m.cores ?? 0}`, used: m.coresUsed, total: m.cores, neutral: true },
      { label: "Memory", value: formatUsage(memory.used, memory.total, formatBytes) ?? "—", ...memory, neutral: true },
      { label: "Running apps", value: String(m.applications.filter((a) => a.state === "RUNNING").length) },
      m.status
        ? { label: "Status", value: statusLabel(m.status), tone: statusTone(m.status) }
        : { label: "Status", value: "—" },
    ];
  });

  const removed = new AbortController();
  onCleanup(() => removed.abort());

  async function stop(request: StopRequest) {
    const { kind, id, name } = request;
    const confirmed = await confirmDialog({
      title: `Stop "${name}"?`,
      message: `The Spark master stops the ${kind} ${id}. You cannot undo this.`,
      confirmLabel: `Stop ${kind}`,
      danger: true,
    });
    if (!confirmed) return;
    const stoppedOn = conn();
    try {
      const { state } = await runTask(`Stopping ${id}…`, () => callSidecar<{ state: string | null }>(
        request.method, { baseUrl: stoppedOn.url, ...connExtras(stoppedOn), ...request.params }, stoppedOn.id));
      reportSuccess(stopResult(id, state));
      const stoppable = kind === "application" ? applications : drivers;
      void followStop({
        conn, stoppedOn, signal: removed.signal,
        isActive: () => stoppable().some((item) => item.id === id && item.active),
      });
    } catch (e) {
      reportError(e);
    }
    invalidateConnection(stoppedOn.id);
  }

  const stopApplication = ({ id, name }: MasterApplication) => void stop({
    kind: "application", id, name: name ?? id, method: "sparkMaster.application.kill", params: { appId: id },
  });
  const stopDriver = ({ id, mainClass }: MasterDriver) => void stop({
    kind: "driver", id, name: mainClass ?? id, method: "sparkMaster.driver.kill", params: { driverId: id },
  });

  return (
    <div class="editor">
      <Show when={summary().length > 0}><SummaryStrip metrics={summary()} /></Show>
      <Show when={master.data()?.status === "STANDBY"}>
        <div class="console-note info">
          This master is in standby and has no data. Use the address of the active master in this connection.
        </div>
      </Show>
      <Tabs tabs={TABS} active={tab()} onSelect={setTab} />
      <Show when={tab() === "Applications"}>
        <div class="toolbar">
          <FilterInput placeholder="Filter" value={filter()} onChange={setFilter} />
          <div class="segmented">
            <For each={APP_STATES}>
              {(s) => <button class={stateFilter() === s ? "active" : ""} onClick={() => setStateFilter(s)}>{s}</button>}
            </For>
          </div>
        </div>
        <DataTable
          tableKey={`spark-master-apps:${conn().id}`}
          data={shownApps()}
          columns={APP_COLUMNS}
          initialSorting={[{ id: "startTime", desc: true }]}
          rowKey={(a) => a.id}
          loading={master.loading()}
          error={master.error()}
          onRetry={master.reload}
          emptyText="No applications"
          filter={filter()}
          selectedKey={selectedAppId()}
          onSelect={(a) => setSelectedAppId(a.id)}
          rowMenu={(a) => [{ label: "Stop Application…", danger: true, disabled: !a.active, onClick: () => stopApplication(a) }]}
        />
        <Show when={selectedApp()}>
          {(app) => (
            <SelectionHeader id={app().id} name={app().name ?? app().id}
              onStop={app().active ? () => stopApplication(app()) : undefined}>
              <OpenInSpark appId={app().id} />
            </SelectionHeader>
          )}
        </Show>
      </Show>
      <Show when={tab() === "Drivers"}>
        <div class="toolbar">
          <FilterInput placeholder="Filter" label="Filter drivers" value={driverFilter()} onChange={setDriverFilter} />
        </div>
        <DataTable
          tableKey={`spark-master-drivers:${conn().id}`}
          data={drivers()}
          columns={DRIVER_COLUMNS}
          initialSorting={[{ id: "submitted", desc: true }]}
          rowKey={(d) => d.id}
          loading={master.loading()}
          error={master.error()}
          onRetry={master.reload}
          emptyText="No drivers. Only applications in cluster mode have a driver here."
          filter={driverFilter()}
          selectedKey={selectedDriverId()}
          onSelect={(d) => setSelectedDriverId(d.id)}
          rowMenu={(d) => [{ label: "Stop Driver…", danger: true, disabled: !d.active, onClick: () => stopDriver(d) }]}
        />
        <Show when={selectedDriver()}>
          {(driver) => (
            <SelectionHeader id={driver().id} name={driver().mainClass ?? driver().id}
              onStop={driver().active ? () => stopDriver(driver()) : undefined} />
          )}
        </Show>
      </Show>
      <Show when={tab() === "Workers"}>
        <div class="toolbar">
          <FilterInput placeholder="Filter" label="Filter workers" value={workerFilter()} onChange={setWorkerFilter} />
        </div>
        <DataTable
          tableKey={`spark-master-workers:${conn().id}`}
          data={master.data()?.workers ?? []}
          columns={WORKER_COLUMNS}
          rowKey={(w) => w.id}
          loading={master.loading()}
          error={master.error()}
          onRetry={master.reload}
          emptyText="No workers"
          filter={workerFilter()}
          selectedKey={selectedWorkerId()}
          onSelect={(w) => setSelectedWorkerId(w.id)}
        />
      </Show>
    </div>
  );
}
