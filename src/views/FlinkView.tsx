import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import CircleStop from "lucide-solid/icons/circle-stop";
import ExternalLink from "lucide-solid/icons/external-link";
import FilterInput from "../components/FilterInput";
import DataTable, { usageColumn, type Col } from "../components/DataTable";
import { useMonitorActions } from "../components/MonitorActions";
import PopupMenu from "../components/PopupMenu";
import DetailHeader from "../components/DetailHeader";
import SplitPane from "../components/SplitPane";
import SummaryStrip, { type Metric } from "../components/SummaryStrip";
import Tabs from "../components/Tabs";
import { connExtras } from "../connections/params";
import type { Connection } from "../connections/types";
import { confirmDialog, promptDialog } from "../dialogs";
import { formatTime } from "../format";
import { openLink } from "../links";
import { callSidecar } from "../sidecar";
import { reportError, reportSuccess, runTask } from "../status";
import { onAppSelection } from "../store";
import FlinkLogs, { JOB_MANAGER } from "./FlinkLogs";
import { waitForSavepoint, type SavepointStatus } from "./flinkSavepoint";
import { followStop } from "./followStop";
import { forgetMissingRow } from "./missingRow";
import { createServerSignal } from "./serverSignal";
import { APPS_STALE_MS, invalidateConnection, sparkQuery } from "./spark/query";

const TABS = ["Jobs", "Task managers", "Logs"] as const;
type Tab = (typeof TABS)[number];
const DETAIL_TABS = ["Vertices", "Exceptions", "Checkpoints"] as const;
type DetailTab = (typeof DETAIL_TABS)[number];
const JOB_STATES = ["All", "Active", "Finished", "Failed"] as const;
type JobStateFilter = (typeof JOB_STATES)[number];
const ENDED_STATES = new Set(["FINISHED", "FAILED", "CANCELED"]);

interface FlinkOverview {
  version: string | null; taskManagers: number; slots: number; freeSlots: number;
  running: number; finished: number; cancelled: number; failed: number;
}

interface FlinkJob {
  id: string; name: string | null; state: string | null; startTime: number | null; endTime: number | null;
  duration: number | null; runningTasks: number; totalTasks: number;
}

interface FlinkVertex {
  id: string; name: string | null; status: string | null; parallelism: number | null; startTime: number | null;
  duration: number | null; recordsIn: number | null; bytesIn: number | null; recordsOut: number | null; bytesOut: number | null;
  busyPercent: number | null; backpressurePercent: number | null;
}

interface FlinkException { name: string | null; time: number | null; task: string | null; stackTrace: string | null }

interface FlinkCheckpoint {
  id: number; status: string | null; kind: string; time: number | null; duration: number | null;
  stateSize: number | null; path: string | null; failure: string | null;
}

interface FlinkCheckpoints { enabled: boolean; completed: number; failed: number; history: FlinkCheckpoint[] }

interface FlinkTaskManager {
  id: string; slots: number | null; freeSlots: number | null; cpuCores: number | null; memory: number | null;
  managedMemory: number | null; lastHeartbeat: number | null;
}

const isActive = (job: FlinkJob) => !ENDED_STATES.has(job.state ?? "");

function inState(job: FlinkJob, filter: JobStateFilter): boolean {
  if (filter === "All") return true;
  if (filter === "Active") return isActive(job);
  return job.state === (filter === "Failed" ? "FAILED" : "FINISHED");
}

const JOB_COLUMNS: Col<FlinkJob>[] = [
  { id: "name", header: "Name", accessor: (j) => j.name, width: 260, flexible: true },
  { id: "state", header: "State", kind: "status", accessor: (j) => j.state, width: 120 },
  { id: "tasks", header: "Running tasks", kind: "progress", accessor: (j) => (isActive(j) ? j.runningTasks : null), progressTotal: (j) => j.totalTasks, width: 130 },
  { id: "startTime", header: "Start time", kind: "date", accessor: (j) => j.startTime, width: 155 },
  { id: "endTime", header: "End time", kind: "date", accessor: (j) => j.endTime, width: 155 },
  { id: "duration", header: "Duration", kind: "duration", accessor: (j) => j.duration, width: 100 },
  { id: "id", header: "ID", accessor: (j) => j.id, width: 260 },
];

const loadColumn = (id: string, header: string, percent: (vertex: FlinkVertex) => number | null): Col<FlinkVertex> => ({
  id, header, kind: "usage", width: 160,
  accessor: (v) => (percent(v) == null ? null : `${percent(v)} %`),
  usage: (v) => ({ used: percent(v), total: 100 }),
});

const VERTEX_COLUMNS: Col<FlinkVertex>[] = [
  { id: "name", header: "Name", accessor: (v) => v.name, width: 280, flexible: true },
  { id: "status", header: "Status", kind: "status", accessor: (v) => v.status, width: 120 },
  { id: "parallelism", header: "Parallelism", kind: "number", accessor: (v) => v.parallelism, width: 100 },
  loadColumn("busy", "Busy (max.)", (v) => v.busyPercent),
  loadColumn("backpressure", "Backpressure (max.)", (v) => v.backpressurePercent),
  { id: "recordsIn", header: "Records received", kind: "count", accessor: (v) => v.recordsIn, width: 140 },
  { id: "recordsOut", header: "Records sent", kind: "count", accessor: (v) => v.recordsOut, width: 120 },
  { id: "bytesIn", header: "Bytes received", kind: "bytes", accessor: (v) => v.bytesIn, width: 130 },
  { id: "bytesOut", header: "Bytes sent", kind: "bytes", accessor: (v) => v.bytesOut, width: 110 },
  { id: "startTime", header: "Start time", kind: "date", accessor: (v) => v.startTime, width: 170 },
  { id: "duration", header: "Duration", kind: "duration", accessor: (v) => v.duration, width: 100 },
];

const CHECKPOINT_COLUMNS: Col<FlinkCheckpoint>[] = [
  { id: "id", header: "ID", kind: "number", accessor: (c) => c.id, width: 70 },
  { id: "status", header: "Status", kind: "status", accessor: (c) => c.status, width: 120 },
  { id: "kind", header: "Type", accessor: (c) => c.kind, width: 110 },
  { id: "time", header: "Trigger time", kind: "date", accessor: (c) => c.time, width: 170 },
  { id: "duration", header: "Duration", kind: "duration", accessor: (c) => c.duration, width: 100 },
  { id: "stateSize", header: "State size", kind: "bytes", accessor: (c) => c.stateSize, width: 110 },
  { id: "path", header: "Path", accessor: (c) => c.path, width: 260 },
  { id: "failure", header: "Failure", accessor: (c) => c.failure, width: 260 },
];

const usedSlots = ({ slots, freeSlots }: FlinkTaskManager) =>
  ({ used: slots == null || freeSlots == null ? null : slots - freeSlots, total: slots });

const TASK_MANAGER_COLUMNS: Col<FlinkTaskManager>[] = [
  { id: "id", header: "ID", accessor: (t) => t.id, width: 260 },
  usageColumn("slots", "Used slots", 140, usedSlots),
  { id: "cpuCores", header: "CPU cores", kind: "number", accessor: (t) => t.cpuCores, width: 100 },
  { id: "memory", header: "Physical memory", kind: "bytes", accessor: (t) => t.memory, width: 140 },
  { id: "managedMemory", header: "Managed memory", kind: "bytes", accessor: (t) => t.managedMemory, width: 140 },
  { id: "lastHeartbeat", header: "Last heartbeat", kind: "date", accessor: (t) => t.lastHeartbeat, width: 170 },
];

interface JobPaneProps { conn: () => Connection; job: FlinkJob }

function Vertices(props: JobPaneProps) {
  const vertices = sparkQuery<FlinkVertex[]>(props.conn, "flink.job.vertices", () => ({ jobId: props.job.id }), APPS_STALE_MS);
  return (
    <DataTable
      tableKey={`flink-vertices:${props.conn().id}`}
      data={vertices.data() ?? []}
      columns={VERTEX_COLUMNS}
      rowKey={(v) => v.id}
      loading={vertices.loading()}
      error={vertices.error()}
      onRetry={vertices.reload}
      emptyText="No vertices"
    />
  );
}

/** The first line often tells only that the job does not restart. The reason is the last cause. */
function lastCause(stackTrace: string | null): string | undefined {
  return [...(stackTrace ?? "").matchAll(/^Caused by: (.+)$/gm)].at(-1)?.[1];
}

function Exceptions(props: JobPaneProps) {
  const exceptions = sparkQuery<FlinkException[]>(props.conn, "flink.job.exceptions", () => ({ jobId: props.job.id }), APPS_STALE_MS);
  return (
    <>
      <Show when={exceptions.error()}>
        <div class="error-banner"><span class="msg">{exceptions.error()}</span><button onClick={exceptions.reload}>Retry</button></div>
      </Show>
      <Show when={exceptions.data()}>
        {(list) => (
          <Show when={list().length > 0} fallback={<div class="nothing">This job has no exceptions.</div>}>
            <div class="console-text nowrap">
              <For each={list()}>
                {(e) => (
                  <>
                    <div class="console-note">{[formatTime(e.time), e.task].filter(Boolean).join(" · ")}</div>
                    <Show when={lastCause(e.stackTrace)}>
                      {(cause) => <aside class="note-failure"><strong>Cause</strong> <span>{cause()}</span></aside>}
                    </Show>
                    <pre class="hdfs-text">{e.stackTrace ?? e.name}</pre>
                  </>
                )}
              </For>
            </div>
          </Show>
        )}
      </Show>
    </>
  );
}

function Checkpoints(props: JobPaneProps) {
  const checkpoints = sparkQuery<FlinkCheckpoints>(props.conn, "flink.job.checkpoints", () => ({ jobId: props.job.id }), APPS_STALE_MS);
  const counted = () => (checkpoints.data()?.completed ?? 0) + (checkpoints.data()?.failed ?? 0) > 0;
  return (
    <Show when={checkpoints.data()?.enabled !== false} fallback={<div class="nothing">This job has no checkpoints.</div>}>
      <Show when={checkpoints.data()}>
        {(data) => <div class="console-note">{`${data().completed} completed, ${data().failed} failed`}</div>}
      </Show>
      <DataTable
        tableKey={`flink-checkpoints:${props.conn().id}`}
        data={checkpoints.data()?.history ?? []}
        columns={CHECKPOINT_COLUMNS}
        rowKey={(c) => String(c.id)}
        loading={checkpoints.loading()}
        error={checkpoints.error()}
        onRetry={checkpoints.reload}
        emptyText={counted() ? "The server keeps no checkpoint history" : "No checkpoints yet"}
      />
    </Show>
  );
}

function SavepointButton(props: { onSavepoint: (stop: boolean) => void }) {
  const [menuAt, setMenuAt] = createSignal<{ x: number; y: number } | null>(null);

  function open(button: HTMLElement) {
    const { left, bottom } = button.getBoundingClientRect();
    setMenuAt({ x: left, y: bottom + 2 });
  }

  return (
    <>
      <button onClick={(e) => open(e.currentTarget)}>Savepoint…</button>
      <Show when={menuAt()}>
        {(at) => (
          <PopupMenu
            x={at().x} y={at().y}
            onClose={() => setMenuAt(null)}
            items={[
              { label: "Make a Savepoint…", onClick: () => props.onSavepoint(false) },
              { label: "Stop with a Savepoint…", danger: true, onClick: () => props.onSavepoint(true) },
            ]}
          />
        )}
      </Show>
    </>
  );
}

const jobPage = (url: string, job: FlinkJob) =>
  `${url}/#/job/${isActive(job) ? "running" : "completed"}/${job.id}/overview`;

interface JobDetailProps extends JobPaneProps {
  url: string;
  tab: DetailTab;
  onTab: (tab: DetailTab) => void;
  onStop: () => void;
  onSavepoint: (stop: boolean) => void;
}

function JobDetail(props: JobDetailProps) {
  return (
    <div class="pane">
      <DetailHeader name={props.job.name ?? props.job.id} id={props.job.id}>
        <button onClick={() => void openLink(jobPage(props.url, props.job))}>
          <ExternalLink size={13} /> Open in Flink
        </button>
        <Show when={isActive(props.job)}>
          <button class="danger" onClick={props.onStop}><CircleStop size={13} /> Stop job</button>
          <SavepointButton onSavepoint={props.onSavepoint} />
        </Show>
      </DetailHeader>
      <Tabs tabs={DETAIL_TABS} active={props.tab} onSelect={props.onTab} />
      <Show when={props.tab === "Vertices"}><Vertices conn={props.conn} job={props.job} /></Show>
      <Show when={props.tab === "Exceptions"}><Exceptions conn={props.conn} job={props.job} /></Show>
      <Show when={props.tab === "Checkpoints"}><Checkpoints conn={props.conn} job={props.job} /></Show>
    </div>
  );
}

function reportSavepoint(name: string, stop: boolean, status: SavepointStatus) {
  if (status.failure) {
    // Flink does not guarantee that the job still runs after a failed stop.
    const advice = stop ? " Check the state of the job." : "";
    reportError(`The savepoint of ${name} failed: ${status.failure}.${advice}`);
    return;
  }
  const result = stop ? `Flink made a savepoint of ${name} and stops the job` : `Flink made a savepoint of ${name}`;
  reportSuccess(status.location ? `${result}: ${status.location}` : result);
}

export default function FlinkView(props: { conn: Connection; tabKey: string }) {
  const conn = () => props.conn;
  const url = () => (conn().url ?? "").replace(/\/+$/, "");
  const [tab, setTab] = createSignal<Tab>("Jobs");
  const [detailTab, setDetailTab] = createSignal<DetailTab>("Vertices");
  const [filter, setFilter] = createSignal("");
  const [stateFilter, setStateFilter] = createSignal<JobStateFilter>("All");
  const [selectedId, setSelectedId] = createServerSignal<string | null>(conn, null);
  const [logManager, setLogManager] = createServerSignal<string>(conn, JOB_MANAGER);
  const overview = sparkQuery<FlinkOverview>(conn, "flink.overview", () => ({}), APPS_STALE_MS);
  const jobs = sparkQuery<FlinkJob[]>(conn, "flink.jobs", () => ({}), APPS_STALE_MS);
  const taskManagers = sparkQuery<FlinkTaskManager[]>(conn, "flink.taskmanagers", () => ({}), APPS_STALE_MS, () => tab() !== "Jobs");
  const shownJobs = createMemo(() => (jobs.data() ?? []).filter((job) => inState(job, stateFilter())));
  const selected = createMemo(() => (jobs.data() ?? []).find((job) => job.id === selectedId()));
  forgetMissingRow({ list: jobs.data, selectedId, row: selected, clear: () => setSelectedId(null) });
  onAppSelection(props.conn.id, (jobId) => {
    setTab("Jobs");
    setFilter("");
    setStateFilter("All");
    setSelectedId(jobId);
  });
  useMonitorActions(props.tabKey, () => conn().id, url);

  function openLogs(taskManagerId: string) {
    setLogManager(taskManagerId);
    setTab("Logs");
  }

  const removed = new AbortController();
  onCleanup(() => removed.abort());

  const summary = createMemo<Metric[]>(() => {
    const o = overview.data();
    if (!o) return [];
    const usedSlots = o.slots - o.freeSlots;
    return [
      { label: "Running jobs", value: String(o.running) },
      { label: "Finished jobs", value: String(o.finished) },
      { label: "Canceled jobs", value: String(o.cancelled) },
      { label: "Failed jobs", value: String(o.failed), tone: o.failed > 0 ? "error" : undefined },
      { label: "Used task slots", value: `${usedSlots} / ${o.slots}`, used: usedSlots, total: o.slots },
      { label: "Task managers", value: String(o.taskManagers) },
      { label: "Flink version", value: o.version ?? "—" },
    ];
  });

  const followJobStop = (jobId: string, stoppedOn: Connection) => void followStop({
    conn, stoppedOn, signal: removed.signal,
    isActive: () => (jobs.data() ?? []).some((job) => job.id === jobId && isActive(job)),
  });

  async function stopJob(job: FlinkJob) {
    const name = job.name || job.id;
    const confirmed = await confirmDialog({
      title: `Stop "${name}"?`,
      message: "Flink cancels the job and makes no savepoint. You cannot undo this.",
      confirmLabel: "Stop job",
      danger: true,
    });
    if (!confirmed) return;
    const stoppedOn = conn();
    try {
      await runTask(`Stopping ${name}…`, () => callSidecar(
        "flink.job.cancel", { baseUrl: stoppedOn.url, ...connExtras(stoppedOn), jobId: job.id }, stoppedOn.id));
      reportSuccess(`Flink accepted the request to stop ${name}`);
      followJobStop(job.id, stoppedOn);
    } catch (e) {
      reportError(e);
    }
    invalidateConnection(stoppedOn.id);
  }

  async function savepointJob(job: FlinkJob, stop: boolean) {
    const name = job.name || job.id;
    const defaultFolder = "Leave the folder empty to use the default folder of the cluster.";
    const answer = await promptDialog({
      title: stop ? `Stop "${name}" with a savepoint` : `Make a savepoint of "${name}"`,
      message: stop ? `Flink stops the job after the savepoint completes. ${defaultFolder}` : defaultFolder,
      placeholder: "Folder, for example s3://bucket/savepoints",
      confirmLabel: stop ? "Stop with savepoint" : "Make savepoint",
      danger: stop,
    });
    if (answer === null) return;
    const usedConn = conn();
    const { id, url: baseUrl } = usedConn;
    const params = { baseUrl, ...connExtras(usedConn), jobId: job.id };
    const targetDirectory = answer.trim();
    try {
      const status = await runTask(`Making a savepoint of ${name}…`, async () => {
        const { requestId } = await callSidecar<{ requestId: string }>(
          "flink.job.savepoint", { ...params, stop, ...(targetDirectory ? { targetDirectory } : {}) }, id);
        return waitForSavepoint(
          () => callSidecar<SavepointStatus>("flink.job.savepoint.status", { ...params, requestId }, id), removed.signal);
      });
      if (status) reportSavepoint(name, stop, status);
      if (stop && status && !status.failure) followJobStop(job.id, usedConn);
    } catch (e) {
      reportError(e);
    }
    invalidateConnection(id);
  }

  return (
    <div class="editor">
      <Show when={overview.error()}>
        <div class="error-banner"><span class="msg">{overview.error()}</span><button onClick={overview.reload}>Retry</button></div>
      </Show>
      <Show when={summary().length > 0}><SummaryStrip metrics={summary()} /></Show>
      <Tabs tabs={TABS} active={tab()} onSelect={setTab} />
      <Show when={tab() === "Jobs"}>
        <div class="toolbar">
          <FilterInput placeholder="Filter" value={filter()} onChange={setFilter} />
          <div class="segmented">
            <For each={JOB_STATES}>
              {(s) => <button class={stateFilter() === s ? "active" : ""} onClick={() => setStateFilter(s)}>{s}</button>}
            </For>
          </div>
        </div>
        <SplitPane
          direction="vertical"
          persistKey={`flink-jobs:${conn().id}`}
          defaultRatio={0.5}
          open={!!selected()}
          onClose={() => setSelectedId(null)}
          first={
            <DataTable
              tableKey={`flink-jobs:${conn().id}`}
              data={shownJobs()}
              columns={JOB_COLUMNS}
              initialSorting={[{ id: "startTime", desc: true }]}
              rowKey={(job) => job.id}
              loading={jobs.loading()}
              error={jobs.error()}
              onRetry={jobs.reload}
              emptyText="No jobs"
              filter={filter()}
              selectedKey={selectedId()}
              onSelect={(job) => setSelectedId(job.id)}
              rowMenu={(job) => [
                { label: "Open in Flink", onClick: () => void openLink(jobPage(url(), job)) },
                { label: "Stop Job…", danger: true, disabled: !isActive(job), onClick: () => void stopJob(job) },
              ]}
            />
          }
          second={
            <Show when={selected()}>
              {(job) => (
                <JobDetail
                  conn={conn} job={job()} url={url()} tab={detailTab()} onTab={setDetailTab}
                  onStop={() => void stopJob(job())} onSavepoint={(stop) => void savepointJob(job(), stop)}
                />
              )}
            </Show>
          }
        />
      </Show>
      <Show when={tab() === "Task managers"}>
        <DataTable
          tableKey={`flink-taskmanagers:${conn().id}`}
          data={taskManagers.data() ?? []}
          columns={TASK_MANAGER_COLUMNS}
          rowKey={(t) => t.id}
          loading={taskManagers.loading()}
          error={taskManagers.error()}
          onRetry={taskManagers.reload}
          emptyText="No task managers"
          rowMenu={(t) => [{ label: "Open Logs", onClick: () => openLogs(t.id) }]}
        />
      </Show>
      <Show when={tab() === "Logs"}>
        <Show when={taskManagers.error()}>
          <div class="error-banner"><span class="msg">{taskManagers.error()}</span><button onClick={taskManagers.reload}>Retry</button></div>
        </Show>
        <FlinkLogs conn={conn} taskManagerIds={(taskManagers.data() ?? []).map((t) => t.id)}
          chosenManager={logManager()} onManager={setLogManager} />
      </Show>
    </div>
  );
}
