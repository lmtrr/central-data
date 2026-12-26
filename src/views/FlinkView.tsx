import { createMemo, createSignal, onCleanup, Show } from "solid-js";
import FilterInput from "../components/FilterInput";
import DataTable from "../components/DataTable";
import { useMonitorActions } from "../components/MonitorActions";
import Segmented from "../components/Segmented";
import SplitPane from "../components/SplitPane";
import SummaryStrip, { type Metric } from "../components/SummaryStrip";
import Tabs from "../components/Tabs";
import { connExtras } from "../connections/params";
import type { Connection } from "../connections/types";
import { confirmDialog, promptDialog } from "../dialogs";
import { openLink } from "../links";
import { callSidecar } from "../sidecar";
import { reportError, reportSuccess, runTask } from "../status";
import { onAppSelection } from "../viewRequests";
import FlinkLogs, { JOB_MANAGER } from "./flink/FlinkLogs";
import { type SavepointStatus, waitForSavepoint } from "./flink/savepoint";
import { followStop } from "./followStop";
import { forgetMissingRow } from "./missingRow";
import { createServerSignal } from "./serverSignal";
import { APPS_STALE_MS, invalidateConnection, sparkQuery } from "./spark/query";
import { type DetailTab, JobDetail } from "./flink/JobDetail";
import { type FlinkJob, inState, isActive, JOB_COLUMNS, JOB_STATES, jobPage, type JobStateFilter } from "./flink/jobs";
import { type FlinkOverview, type FlinkTaskManager, TASK_MANAGER_COLUMNS } from "./flink/cluster";

const TABS = ["Jobs", "Task managers", "Logs"] as const;
type Tab = (typeof TABS)[number];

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
          <Segmented label="State" choices={JOB_STATES} value={stateFilter()} onPick={setStateFilter} />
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
              emptyText={jobs.data()?.length ? "No jobs have this state" : "No jobs"}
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
