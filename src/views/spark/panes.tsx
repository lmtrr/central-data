import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import DataTable, { usageColumn, type Col } from "../../components/DataTable";
import DetailGrid, { type Detail } from "../../components/DetailGrid";
import SplitPane from "../../components/SplitPane";
import PaneHeader from "../../components/PaneHeader";
import SummaryStrip, { type Metric } from "../../components/SummaryStrip";
import Tabs from "../../components/Tabs";
import { ColumnsChooser } from "../../components/ColumnsChooser";
import { LABELS } from "../../spark/labels";
import { formatBytes, formatDuration, formatTime, formatUsage, latestAttempt } from "../../format";
import type {
  EnvironmentInfo, ExecutorSummary, JobData, RddStorageInfo, StageData,
} from "../../spark/types";
import type { DagResult } from "../../spark/dag";
import { appDetailStaleMs, appParams, sparkQuery } from "./query";
import DagView from "./DagView";
import { reportCount, runningCount, type PaneProps } from "./common";
import { forgetMissingRow } from "../missingRow";
import FailureReason from "./FailureReason";
import StageDetail from "./StageDetail";
import ChevronRight from "lucide-solid/icons/chevron-right";

export { default as ConsolePane } from "./ConsolePane";
export { default as SqlPane } from "./SqlPane";

export function InfoPane(props: PaneProps) {
  const attempt = () => latestAttempt(props.app);
  const rows = createMemo(() => {
    const a = attempt();
    if (!a) return [];
    const entries: Detail[] = [
      ["App ID", props.app.id],
      ["Name", props.app.name],
      ["Attempt ID", a.attemptId ?? "—"],
      ["Spark User", a.sparkUser ?? "—"],
      ["Spark Version", a.appSparkVersion ?? "—"],
      ["Start Time", formatTime(a.startTime)],
      ["End Time", formatTime(a.endTime)],
      ["Last Updated", formatTime(a.lastUpdated)],
      ["Duration", formatDuration(a.duration)],
      ["Completed", a.completed ? "Yes" : "No"],
    ];
    return entries;
  });
  return <DetailGrid rows={rows()} />;
}

function elapsed(start: number | null | undefined, end: number | null | undefined, running: boolean): number | null {
  if (start == null) return null;
  if (end != null) return end - start;
  return running ? Date.now() - start : null;
}

const JOB_COLUMNS: Col<JobData>[] = [
  { id: "id", header: LABELS.job.id, kind: "number", accessor: (j) => j.id, width: 70 },
  { id: "status", header: LABELS.job.status, kind: "status", accessor: (j) => j.status, width: 110 },
  { id: "name", header: LABELS.job.name, accessor: (j) => j.name, width: 320 },
  { id: "submissionTime", header: LABELS.job.submissionTime, kind: "date", accessor: (j) => j.submissionTime, width: 170 },
  {
    id: "tasks", header: LABELS.job.tasks, kind: "progress",
    accessor: (j) => j.numCompletedTasks, progressTotal: (j) => j.numTasks, width: 140,
  },
  {
    id: "duration", header: LABELS.job.duration, kind: "duration", width: 100,
    accessor: (j) => elapsed(j.submissionTime, j.completionTime, j.status === "RUNNING"),
  },
];

// An active stage runs now. In other services, ACTIVE means healthy.
const stageTone = (stage: StageData) => (stage.status === "ACTIVE" ? "running" : undefined);

const STAGE_COLUMNS: Col<StageData>[] = [
  { id: "id", header: LABELS.stage.id, kind: "number", accessor: (s) => s.id, width: 80 },
  { id: "status", header: LABELS.stage.status, kind: "status", accessor: (s) => s.status, tone: stageTone, width: 100 },
  { id: "name", header: LABELS.stage.name, accessor: (s) => s.name, width: 250 },
  {
    id: "duration", header: LABELS.stage.duration, kind: "duration", width: 100,
    accessor: (s) => elapsed(s.firstTaskLaunchedTime, s.completionTime, s.status === "ACTIVE"),
  },
  {
    id: "tasks", header: LABELS.stage.tasks, kind: "progress",
    accessor: (s) => s.numCompleteTasks, progressTotal: (s) => s.numTasks, width: 140,
  },
  { id: "input", header: LABELS.stage.input, kind: "bytes", accessor: (s) => s.inputBytes, width: 100 },
  { id: "output", header: LABELS.stage.output, kind: "bytes", accessor: (s) => s.outputBytes, width: 100 },
  { id: "shuffleRead", header: LABELS.stage.shuffleRead, kind: "bytes", accessor: (s) => s.shuffleReadBytes, width: 120 },
  { id: "shuffleWrite", header: LABELS.stage.shuffleWrite, kind: "bytes", accessor: (s) => s.shuffleWriteBytes, width: 120 },
];

const stageKey = (stage: StageData) => `${stage.id}:${stage.attemptId}`;

export function JobsPane(props: PaneProps) {
  const jobs = sparkQuery<JobData[]>(props.conn, "spark.jobs", () => appParams(props.app), () => appDetailStaleMs(props.app));
  const stages = sparkQuery<StageData[]>(props.conn, "spark.stages", () => appParams(props.app), () => appDetailStaleMs(props.app));
  const [selectedId, setSelectedId] = createSignal<number | null>(null);
  const selected = createMemo(() => (jobs.data() ?? []).find((j) => j.id === selectedId()) ?? null);
  forgetMissingRow({ list: jobs.data, selectedId, row: selected, clear: () => setSelectedId(null) });
  const [rightTab, setRightTab] = createSignal("Stages");
  const [jobFilter, setJobFilter] = createSignal("");
  createEffect(() => {
    const id = props.jumpTo?.();
    if (id == null || !(jobs.data() ?? []).some((j) => j.id === id)) return;
    setSelectedId(id);
    props.onJumped?.();
  });
  reportCount(props, "Jobs", () => jobs.data()?.length, () => runningCount(jobs.data()));
  const dag = sparkQuery<DagResult>(props.conn, "spark.dag.job", () => ({
    ...appParams(props.app),
    jobId: String(selected()?.id ?? -1),
  }), () => appDetailStaleMs(props.app), () => selected() != null);
  const jobStages = createMemo(() => {
    const job = selected();
    if (!job) return null;
    const ids = new Set(job.stageIds);
    return (stages.data() ?? []).filter((s) => ids.has(s.id));
  });
  return (
    <SplitPane
      direction="horizontal"
      persistKey={`jobs:${props.conn().id}`}
      open={!!selected()}
      onClose={() => setSelectedId(null)}
      defaultRatio={0.6}
      minPx={280}
      first={
        <div class="pane">
          <PaneHeader
            right={<ColumnsChooser tableKey={`spark-jobs:${props.conn().id}`} />}
          >
            <span class="pane-title">{(jobs.data() ?? []).length} jobs</span>
            <input
              class="pane-filter"
              placeholder="Filter"
              value={jobFilter()}
              onInput={(e) => setJobFilter(e.currentTarget.value)}
            />
          </PaneHeader>
          <DataTable
            tableKey={`spark-jobs:${props.conn().id}`}
            data={jobs.data() ?? []}
            columns={JOB_COLUMNS}
            rowKey={(j) => String(j.id)}
            loading={jobs.loading()}
            error={jobs.error()}
            onRetry={jobs.reload}
            emptyText="No jobs"
            selectedKey={selected() ? String(selected()!.id) : null}
            onSelect={(j) => setSelectedId(j.id)}
            filter={jobFilter()}
            hideChooser
          />
        </div>
      }
      second={
        <Show when={selected()}>
          <div style={{ display: "flex", "flex-direction": "column", flex: 1, "min-height": 0, "min-width": 0 }}>
            <PaneHeader
              closable
              right={(
                <Show when={rightTab() === "Stages"}>
                  <ColumnsChooser tableKey={`spark-job-stages:${props.conn().id}`} />
                </Show>
              )}
            >
              <Tabs tabs={["Stages", "DAG"]} active={rightTab()} onSelect={setRightTab} />
            </PaneHeader>
            <For each={jobStages()?.filter((stage) => stage.failureReason)}>
              {(stage) => <FailureReason title={`Stage ${stage.id}`} text={stage.failureReason!} />}
            </For>
            <Show when={rightTab() === "Stages"}>
              <Show when={jobStages()}>
                {(list) => (
                  <DataTable
                    tableKey={`spark-job-stages:${props.conn().id}`}
                    data={list()}
                    columns={STAGE_COLUMNS}
                    rowKey={stageKey}
                    loading={stages.loading()}
                    error={stages.error()}
                    onRetry={stages.reload}
                    emptyText="No stages"
                    onOpen={(s) => props.onStageClick?.(s.id, s.attemptId)}
                    rowMenu={(s) => [{ label: "Open Stage", onClick: () => props.onStageClick?.(s.id, s.attemptId) }]}
                    hideChooser
                  />
                )}
              </Show>
            </Show>
            <Show when={rightTab() === "DAG"}>
              <DagView
                dag={dag.data()}
                loading={dag.loading()}
                error={dag.error()}
                onRetry={dag.reload}
                onStageClick={props.onStageClick}
              />
            </Show>
          </div>
        </Show>
      }
    />
  );
}

export function StagesPane(props: PaneProps) {
  const stages = sparkQuery<StageData[]>(props.conn, "spark.stages", () => appParams(props.app), () => appDetailStaleMs(props.app));
  const [selectedKey, setSelectedKey] = createSignal<string | null>(null);
  const selected = createMemo(() => (stages.data() ?? []).find((s) => stageKey(s) === selectedKey()) ?? null);
  forgetMissingRow({ list: stages.data, selectedId: selectedKey, row: selected, clear: () => setSelectedKey(null) });
  const [stageFilter, setStageFilter] = createSignal("");
  reportCount(props, "Stages", () => stages.data()?.length, () => runningCount(stages.data()));
  createEffect(() => {
    const id = props.jumpTo?.();
    if (id == null) return;
    const attempt = props.jumpAttempt?.();
    const stage = (stages.data() ?? []).find((s) => s.id === id && (attempt === undefined || s.attemptId === attempt));
    if (stage) { setSelectedKey(stageKey(stage)); props.onJumped?.(); }
  });
  return (
    <SplitPane
      direction="horizontal"
      persistKey={`stages:${props.conn().id}`}
      open={!!selected()}
      onClose={() => setSelectedKey(null)}
      defaultRatio={0.6}
      minPx={280}
      first={
        <div class="pane">
          <PaneHeader
            right={<ColumnsChooser tableKey={`spark-stages:${props.conn().id}`} />}
          >
            <span class="pane-title">{(stages.data() ?? []).length} stages</span>
            <input
              class="pane-filter"
              placeholder="Filter"
              value={stageFilter()}
              onInput={(e) => setStageFilter(e.currentTarget.value)}
            />
          </PaneHeader>
          <DataTable
            tableKey={`spark-stages:${props.conn().id}`}
            data={stages.data() ?? []}
            columns={STAGE_COLUMNS}
            rowKey={stageKey}
            loading={stages.loading()}
            error={stages.error()}
            onRetry={stages.reload}
            emptyText="No stages"
            selectedKey={selectedKey()}
            onSelect={(s) => setSelectedKey(stageKey(s))}
            filter={stageFilter()}
            hideChooser
          />
        </div>
      }
      second={
        <Show when={selected()}>
          {(s) => <StageDetail conn={props.conn} app={props.app} stage={s()} onStageClick={props.onStageClick} />}
        </Show>
      }
    />
  );
}

// Dynamic allocation removes idle executors, so a dead executor is not an error.
const EXECUTOR_COLUMNS: Col<ExecutorSummary>[] = [
  { id: "id", header: LABELS.executor.id, accessor: (e) => e.id, width: 90 },
  { id: "address", header: LABELS.executor.address, accessor: (e) => e.address, width: 170 },
  { id: "active", header: LABELS.executor.active, kind: "status", accessor: (e) => (e.active ? "Active" : "Dead"),
    tone: (e) => (e.active ? "success" : "neutral"), width: 120 },
  usageColumn("memoryUsed", LABELS.executor.storageMemory, 210, (e) => ({ used: e.memoryUsed, total: e.maxMemory }), formatBytes),
  { id: "activeTasks", header: LABELS.executor.activeTasks, kind: "count", accessor: (e) => e.activeTasks, width: 100 },
  { id: "failedTasks", header: LABELS.executor.failedTasks, kind: "count", accessor: (e) => e.failedTasks, width: 100 },
  { id: "completedTasks", header: LABELS.executor.completedTasks, kind: "count", accessor: (e) => e.completedTasks, width: 130 },
  { id: "totalTasks", header: LABELS.executor.totalTasks, kind: "count", accessor: (e) => e.totalTasks, width: 90 },
  { id: "cores", header: LABELS.executor.cores, kind: "number", accessor: (e) => e.totalCores, width: 90 },
  { id: "diskUsed", header: LABELS.executor.diskUsed, kind: "bytes", accessor: (e) => e.diskUsed, width: 100 },
  { id: "taskTime", header: LABELS.executor.taskTime, kind: "duration", accessor: (e) => e.totalDuration, width: 100 },
  { id: "gcTime", header: LABELS.executor.gcTime, kind: "duration", accessor: (e) => e.totalGCTime, width: 90 },
  { id: "input", header: LABELS.executor.input, kind: "bytes", accessor: (e) => e.totalInputBytes, width: 100 },
  { id: "shuffleRead", header: LABELS.executor.shuffleRead, kind: "bytes", accessor: (e) => e.totalShuffleRead, width: 120 },
  { id: "shuffleWrite", header: LABELS.executor.shuffleWrite, kind: "bytes", accessor: (e) => e.totalShuffleWrite, width: 120 },
  { id: "removeReason", header: LABELS.executor.removeReason, accessor: (e) => e.removeReason, width: 260 },
];

export function ExecutorsPane(props: PaneProps) {
  const executors = sparkQuery<ExecutorSummary[]>(props.conn, "spark.executors", () => appParams(props.app), () => appDetailStaleMs(props.app));
  const metrics = createMemo<Metric[]>(() => {
    const list = executors.data() ?? [];
    const active = list.filter((e) => e.active);
    const sum = (value: (e: ExecutorSummary) => number | undefined) => active.reduce((total, e) => total + (value(e) ?? 0), 0);
    const dead = list.length - active.length;
    const failedTasks = list.reduce((total, e) => total + (e.failedTasks ?? 0), 0);
    const memory = { used: sum((e) => e.memoryUsed), total: sum((e) => e.maxMemory) };
    return [
      { label: "Active", value: String(active.length) },
      { label: "Dead", value: String(dead) },
      { label: "Cores", value: String(sum((e) => e.totalCores)) },
      { label: "Storage memory", value: formatUsage(memory.used, memory.total, formatBytes)!, ...memory },
      { label: "Tasks running", value: String(sum((e) => e.activeTasks)) },
      { label: "Failed tasks", value: String(failedTasks), tone: failedTasks > 0 ? "error" : undefined },
    ];
  });
  reportCount(props, "Executors", () => executors.data()?.length);
  return (
    <div style={{ display: "flex", "flex-direction": "column", flex: 1, "min-height": 0 }}>
      <SummaryStrip metrics={metrics()} />
      <DataTable
        tableKey={`spark-executors:${props.conn().id}`}
        data={executors.data() ?? []}
        columns={EXECUTOR_COLUMNS}
        rowKey={(e) => e.id}
        loading={executors.loading()}
        error={executors.error()}
        onRetry={executors.reload}
        emptyText="No executors"
      />
    </div>
  );
}

const ENV_SECTIONS: [keyof EnvironmentInfo | "runtime", string][] = [
  ["runtime", "Runtime"],
  ["sparkProperties", "Spark Properties"],
  ["hadoopProperties", "Hadoop Properties"],
  ["systemProperties", "System Properties"],
  ["metricsProperties", "Metrics Properties"],
  ["classpathEntries", "Classpath Entries"],
];

type EnvironmentRow = [string, string | null | undefined];

function environmentRows(env: EnvironmentInfo, key: string): EnvironmentRow[] {
  if (key !== "runtime") return (env as unknown as Record<string, EnvironmentRow[]>)[key] ?? [];
  const { javaVersion, javaHome, scalaVersion } = env.runtime;
  return [["Java Version", javaVersion], ["Java Home", javaHome], ["Scala Version", scalaVersion]];
}

export function EnvironmentPane(props: PaneProps) {
  const env = sparkQuery<EnvironmentInfo>(props.conn, "spark.environment", () => appParams(props.app), () => appDetailStaleMs(props.app));
  const [filter, setFilter] = createSignal("");
  const [collapsed, setCollapsed] = createSignal<Record<string, boolean>>({});

  const rows = createMemo(() => {
    const data = env.data();
    const text = filter().trim().toLowerCase();
    return new Map(ENV_SECTIONS.map(([key]) => [key, data ? environmentRows(data, key).filter((row) =>
      row.some((cell) => cell?.toLowerCase().includes(text))) : []]));
  });
  const sections = createMemo(() => ENV_SECTIONS.filter(([key]) => rows().get(key)!.length > 0));

  return (
    <div style={{ display: "flex", "flex-direction": "column", flex: 1, "min-height": 0 }}>
      <div class="toolbar">
        <input placeholder="Filter" value={filter()} onInput={(e) => setFilter(e.currentTarget.value)} />
      </div>
      <div style={{ flex: 1, overflow: "auto" }}>
        <Show when={env.error()}>
          <div class="error-banner"><span class="msg">{env.error()}</span><button onClick={env.reload}>Retry</button></div>
        </Show>
        <Show when={env.data()} fallback={<Show when={env.loading()}><div class="nothing">Loading…</div></Show>}>
          <For each={sections()} fallback={<div class="nothing">No property matches the filter</div>}>
            {([key, label]) => (
              <div class="kv-section">
                <button class={`head ${collapsed()[key] ? "" : "open"}`} aria-expanded={!collapsed()[key]} onClick={() => setCollapsed({ ...collapsed(), [key]: !collapsed()[key] })}>
                  <ChevronRight size={13} class="disclosure" /> {label} <span class="subtab-count">{rows().get(key)!.length}</span>
                </button>
                <Show when={!collapsed()[key]}>
                  <div class="kv-grid">
                    <table>
                      <For each={rows().get(key)}>
                        {([k, v]) => <tr><td class="k" title={k}>{k}</td><td title={v ?? undefined}>{v ?? "—"}</td></tr>}
                      </For>
                    </table>
                  </div>
                </Show>
              </div>
            )}
          </For>
        </Show>
      </div>
    </div>
  );
}

const RDD_COLUMNS: Col<RddStorageInfo>[] = [
  { id: "id", header: LABELS.rdd.id, kind: "number", accessor: (r) => r.id, width: 60 },
  { id: "name", header: LABELS.rdd.name, accessor: (r) => r.name, width: 240 },
  { id: "storageLevel", header: LABELS.rdd.storageLevel, accessor: (r) => r.storageLevel, width: 180 },
  {
    id: "cached", header: LABELS.rdd.cachedPartitions, kind: "progress",
    accessor: (r) => r.numCachedPartitions, progressTotal: (r) => r.numPartitions, width: 140,
  },
  { id: "memoryUsed", header: LABELS.rdd.memoryUsed, kind: "bytes", accessor: (r) => r.memoryUsed, width: 110 },
  { id: "diskUsed", header: LABELS.rdd.diskUsed, kind: "bytes", accessor: (r) => r.diskUsed, width: 100 },
];

export function StoragePane(props: PaneProps) {
  const rdds = sparkQuery<RddStorageInfo[]>(props.conn, "spark.storage", () => appParams(props.app), () => appDetailStaleMs(props.app));
  return (
    <DataTable
      tableKey={`spark-rdds:${props.conn().id}`}
      data={rdds.data() ?? []}
      columns={RDD_COLUMNS}
      rowKey={(r) => String(r.id)}
      loading={rdds.loading()}
      error={rdds.error()}
      onRetry={rdds.reload}
      emptyText="No cached RDDs"
    />
  );
}
