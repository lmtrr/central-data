import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import DataTable, { type Col } from "../../components/DataTable";
import SplitPane from "../../components/SplitPane";
import PaneHeader from "../../components/PaneHeader";
import { ColumnsChooser } from "../../components/ColumnsChooser";
import { LABELS } from "../../spark/labels";
import { formatBytes, formatDuration, formatDurationNs, formatTime, latestAttempt } from "../../format";
import type {
  EnvironmentInfo, ExecutorSummary, JobData, RddStorageInfo, SqlExecutionInfo, StageData, TaskData,
} from "../../spark/types";
import type { Connection } from "../../connections/types";
import type { SparkApplication } from "../../format";
import type { DagResult } from "../../spark/dag";
import { appDetailStaleMs, appParams, sparkQuery } from "./query";
import DagView from "./DagView";
import ChevronRight from "lucide-solid/icons/chevron-right";

export { default as ConsolePane } from "./ConsolePane";

interface PaneProps {
  conn: () => Connection;
  app: SparkApplication;
  onCounts?: (update: Record<string, TabCount | undefined>) => void;
  onStageClick?: (stageId: number) => void;
  jumpTo?: () => number | null;
  onJumped?: () => void;
}

export interface TabCount {
  total: number;
  running: number;
}

function reportCount(props: PaneProps, name: string, n: () => number | undefined, running: () => number = () => 0): void {
  createEffect(() => {
    const total = n();
    props.onCounts?.({ [name]: total === undefined ? undefined : { total, running: running() } });
  });
}

function SubTabs(props: { tabs: string[]; active: () => string; onPick: (t: string) => void }) {
  return (
    <div class="subtabs">
      <For each={props.tabs}>
        {(t) => (
          <div class={`subtab ${props.active() === t ? "active" : ""}`} onClick={() => props.onPick(t)}>{t}</div>
        )}
      </For>
    </div>
  );
}

export function InfoPane(props: PaneProps) {
  const attempt = () => latestAttempt(props.app);
  const rows = createMemo(() => {
    const a = attempt();
    if (!a) return [];
    const entries: [string, string][] = [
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
  return (
    <div class="kv-grid">
      <table>
        <For each={rows()}>
          {([k, v]) => <tr><td class="k">{k}</td><td>{v}</td></tr>}
        </For>
      </table>
    </div>
  );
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
    accessor: (j) => (j.submissionTime != null && j.completionTime != null
      ? j.completionTime - j.submissionTime
      : null),
  },
];

const STAGE_COLUMNS: Col<StageData>[] = [
  { id: "id", header: LABELS.stage.id, kind: "number", accessor: (s) => s.id, width: 80 },
  { id: "name", header: LABELS.stage.name, accessor: (s) => s.name, width: 280 },
  {
    id: "duration", header: LABELS.stage.duration, kind: "duration", width: 100,
    accessor: (s) => (s.firstTaskLaunchedTime != null && s.completionTime != null
      ? s.completionTime - s.firstTaskLaunchedTime
      : s.executorRunTime || null),
  },
  {
    id: "tasks", header: LABELS.stage.tasks, kind: "progress",
    accessor: (s) => s.numCompleteTasks, progressTotal: (s) => s.numTasks, width: 140,
  },
  { id: "status", header: LABELS.stage.status, kind: "status", accessor: (s) => s.status, width: 100 },
  { id: "input", header: LABELS.stage.input, kind: "bytes", accessor: (s) => s.inputBytes, width: 100 },
  { id: "output", header: LABELS.stage.output, kind: "bytes", accessor: (s) => s.outputBytes, width: 100 },
  { id: "shuffleRead", header: LABELS.stage.shuffleRead, kind: "bytes", accessor: (s) => s.shuffleReadBytes, width: 120 },
  { id: "shuffleWrite", header: LABELS.stage.shuffleWrite, kind: "bytes", accessor: (s) => s.shuffleWriteBytes, width: 120 },
];

const stageKey = (stage: StageData) => `${stage.id}:${stage.attemptId}`;

const TASK_COLUMNS: Col<TaskData>[] = [
  { id: "id", header: LABELS.task.id, kind: "number", accessor: (t) => t.id, width: 80 },
  { id: "index", header: LABELS.task.index, kind: "number", accessor: (t) => t.index, width: 70 },
  { id: "launchTime", header: LABELS.task.launchTime, kind: "date", accessor: (t) => t.launchTime, width: 170 },
  { id: "host", header: LABELS.task.host, accessor: (t) => t.host, width: 140 },
  { id: "speculative", header: LABELS.task.speculative, accessor: (t) => (t.speculative ? "Yes" : "No"), width: 90 },
  { id: "duration", header: LABELS.task.duration, kind: "duration", accessor: (t) => t.duration, width: 90 },
  { id: "status", header: LABELS.task.status, kind: "status", accessor: (t) => t.status, width: 100 },
];

export function JobsPane(props: PaneProps) {
  const jobs = sparkQuery<JobData[]>(props.conn, "spark.jobs", () => appParams(props.app), () => appDetailStaleMs(props.app));
  const stages = sparkQuery<StageData[]>(props.conn, "spark.stages", () => appParams(props.app), () => appDetailStaleMs(props.app));
  const [selectedId, setSelectedId] = createSignal<number | null>(null);
  const selected = createMemo(() => (jobs.data() ?? []).find((j) => j.id === selectedId()) ?? null);
  const [rightTab, setRightTab] = createSignal("Stages");
  const [jobFilter, setJobFilter] = createSignal("");
  reportCount(props, "Jobs", () => jobs.data()?.length, () => (jobs.data() ?? []).filter((j) => j.status === "RUNNING").length);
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
        <Show when={selected()} fallback={<div class="nothing">{LABELS.nothingSelected}</div>}>
          <div style={{ display: "flex", "flex-direction": "column", flex: 1, "min-height": 0, "min-width": 0 }}>
            <PaneHeader
              right={(
                <Show when={rightTab() === "Stages"}>
                  <ColumnsChooser tableKey={`spark-job-stages:${props.conn().id}`} />
                </Show>
              )}
            >
              <SubTabs tabs={["Stages", "DAG"]} active={rightTab} onPick={setRightTab} />
            </PaneHeader>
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
  const [stageFilter, setStageFilter] = createSignal("");
  reportCount(props, "Stages", () => stages.data()?.length, () => (stages.data() ?? []).filter((s) => s.status === "RUNNING").length);
  createEffect(() => {
    const id = props.jumpTo?.();
    if (id == null) return;
    const stage = (stages.data() ?? []).find((s) => s.id === id);
    if (stage) { setSelectedKey(stageKey(stage)); props.onJumped?.(); }
  });
  return (
    <SplitPane
      direction="horizontal"
      persistKey={`stages:${props.conn().id}`}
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
        <Show when={selected()} fallback={<div class="nothing">{LABELS.nothingSelected}</div>}>
          {(s) => <StageDetail conn={props.conn} app={props.app} stage={s()} onStageClick={props.onStageClick} />}
        </Show>
      }
    />
  );
}

type MetricKind = "number" | "bytes" | "ns" | "ms" | "date" | "text";

const STAGE_METRIC_KEYS: [keyof StageData, string, MetricKind][] = [
  ["numTasks", LABELS.stage.tasks, "number"],
  ["executorRunTime", LABELS.stage.executorRunTime, "ms"],
  ["executorCpuTime", LABELS.stage.executorCpuTime, "ns"],
  ["jvmGcTime", LABELS.stage.jvmGcTime, "ms"],
  ["inputBytes", LABELS.stage.input, "bytes"],
  ["outputBytes", LABELS.stage.output, "bytes"],
  ["shuffleReadBytes", LABELS.stage.shuffleRead, "bytes"],
  ["shuffleWriteBytes", LABELS.stage.shuffleWrite, "bytes"],
  ["memoryBytesSpilled", LABELS.stage.memoryBytesSpilled, "bytes"],
  ["diskBytesSpilled", LABELS.stage.diskBytesSpilled, "bytes"],
  ["submissionTime", LABELS.stage.submissionTime, "date"],
  ["completionTime", LABELS.stage.completionTime, "date"],
  ["schedulingPool", LABELS.stage.schedulingPool, "text"],
];

function formatMetric(value: unknown, kind: MetricKind): string {
  if (value == null || value === "") return "—";
  switch (kind) {
    case "bytes": return formatBytes(Number(value));
    case "ns": return formatDurationNs(Number(value));
    case "ms": return formatDuration(Number(value));
    case "date": return formatTime(value as number);
    default: return String(value);
  }
}

function StageDetail(props: {
  conn: () => Connection;
  app: SparkApplication;
  stage: StageData;
  onStageClick?: (stageId: number) => void;
}) {
  const [tab, setTab] = createSignal("Metrics");
  const tasks = sparkQuery<TaskData[]>(props.conn, "spark.stage.tasks", () => ({
    ...appParams(props.app),
    stageId: String(props.stage.id),
    stageAttemptId: String(props.stage.attemptId),
  }), () => appDetailStaleMs(props.app));
  const dag = sparkQuery<DagResult>(props.conn, "spark.dag.stage", () => ({
    ...appParams(props.app),
    stageId: String(props.stage.id),
    stageAttemptId: String(props.stage.attemptId),
  }), () => appDetailStaleMs(props.app));
  const metricRows = createMemo(() =>
    STAGE_METRIC_KEYS.map(([key, label, kind]): [string, string] =>
      [label, formatMetric(props.stage[key], kind)]),
  );
  return (
    <div style={{ display: "flex", "flex-direction": "column", flex: 1, "min-height": 0, "min-width": 0 }}>
      <PaneHeader
        right={(
          <Show when={tab() === "Tasks"}>
            <ColumnsChooser tableKey={`spark-tasks:${props.conn().id}`} />
          </Show>
        )}
      >
        <SubTabs tabs={["Metrics", "Tasks", "DAG"]} active={tab} onPick={setTab} />
      </PaneHeader>
      <Show when={tab() === "Metrics"}>
        <div class="kv-grid" style={{ flex: 1, overflow: "auto" }}>
          <table>
            <For each={metricRows()}>
              {([k, v]) => <tr><td class="k">{k}</td><td>{v}</td></tr>}
            </For>
          </table>
        </div>
      </Show>
      <Show when={tab() === "Tasks"}>
        <DataTable
          tableKey={`spark-tasks:${props.conn().id}`}
          data={tasks.data() ?? []}
          columns={TASK_COLUMNS}
          rowKey={(t) => String(t.id)}
          loading={tasks.loading()}
          error={tasks.error()}
          onRetry={tasks.reload}
          emptyText="No tasks"
          hideChooser
        />
      </Show>
      <Show when={tab() === "DAG"}>
        <DagView
          dag={dag.data()}
          loading={dag.loading()}
          error={dag.error()}
          onRetry={dag.reload}
          onStageClick={props.onStageClick}
        />
      </Show>
    </div>
  );
}

const EXECUTOR_COLUMNS: Col<ExecutorSummary>[] = [
  { id: "id", header: LABELS.executor.id, accessor: (e) => e.id, width: 90 },
  { id: "address", header: LABELS.executor.address, accessor: (e) => e.address, width: 170 },
  { id: "active", header: LABELS.executor.active, accessor: (e) => (e.active ? "Yes" : "No"), width: 70 },
  { id: "activeTasks", header: LABELS.executor.activeTasks, kind: "number", accessor: (e) => e.activeTasks, width: 100 },
  { id: "failedTasks", header: LABELS.executor.failedTasks, kind: "number", accessor: (e) => e.failedTasks, width: 100 },
  { id: "completedTasks", header: LABELS.executor.completedTasks, kind: "number", accessor: (e) => e.completedTasks, width: 130 },
  { id: "totalTasks", header: LABELS.executor.totalTasks, kind: "number", accessor: (e) => e.totalTasks, width: 90 },
  { id: "cores", header: LABELS.executor.cores, kind: "number", accessor: (e) => e.totalCores, width: 90 },
  { id: "memoryUsed", header: LABELS.executor.memoryUsed, kind: "bytes", accessor: (e) => e.memoryUsed, width: 110 },
  { id: "maxMemory", header: LABELS.executor.maxMemory, kind: "bytes", accessor: (e) => e.maxMemory, width: 110 },
  { id: "diskUsed", header: LABELS.executor.diskUsed, kind: "bytes", accessor: (e) => e.diskUsed, width: 100 },
];

export function ExecutorsPane(props: PaneProps) {
  const executors = sparkQuery<ExecutorSummary[]>(props.conn, "spark.executors", () => appParams(props.app), () => appDetailStaleMs(props.app));
  const counts = createMemo(() => {
    const list = executors.data() ?? [];
    return {
      active: list.filter((e) => e.active).length,
      dead: list.filter((e) => !e.active).length,
      total: list.length,
    };
  });
  reportCount(props, "Executors", () => (executors.data() ? counts().total : undefined));
  return (
    <div style={{ display: "flex", "flex-direction": "column", flex: 1, "min-height": 0 }}>
      <div class="summary-strip">
        <div class="metric"><div class="value">{counts().active}</div><div class="label">Active</div></div>
        <div class="metric"><div class="value">{counts().dead}</div><div class="label">Dead</div></div>
        <div class="metric"><div class="value">{counts().total}</div><div class="label">Total</div></div>
      </div>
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

export function EnvironmentPane(props: PaneProps) {
  const env = sparkQuery<EnvironmentInfo>(props.conn, "spark.environment", () => appParams(props.app), () => appDetailStaleMs(props.app));
  const [filter, setFilter] = createSignal("");
  const [collapsed, setCollapsed] = createSignal<Record<string, boolean>>({});

  const rowsFor = (key: string): [string, string][] => {
    const data = env.data();
    if (!data) return [];
    if (key === "runtime") {
      return [
        ["Java Version", data.runtime.javaVersion],
        ["Java Home", data.runtime.javaHome],
        ["Scala Version", data.runtime.scalaVersion],
      ];
    }
    return ((data as unknown as Record<string, [string, string][]>)[key] ?? [])
      .filter(([k]) => k.toLowerCase().includes(filter().toLowerCase()));
  };

  return (
    <div style={{ display: "flex", "flex-direction": "column", flex: 1, "min-height": 0 }}>
      <div class="toolbar">
        <input placeholder="Filter" value={filter()} onInput={(e) => setFilter(e.currentTarget.value)} />
      </div>
      <div style={{ flex: 1, overflow: "auto" }}>
        <Show when={env.error()}>
          <div class="error-banner"><span class="msg">{env.error()}</span><button onClick={env.reload}>Retry</button></div>
        </Show>
        <For each={ENV_SECTIONS}>
          {([key, label]) => (
            <div class="kv-section">
              <div class={`head ${collapsed()[key] ? "" : "open"}`} onClick={() => setCollapsed({ ...collapsed(), [key]: !collapsed()[key] })}>
                <ChevronRight size={13} class="disclosure" /> {label}
              </div>
              <Show when={!collapsed()[key]}>
                <div class="kv-grid">
                  <table>
                    <For each={rowsFor(key)}>
                      {([k, v]) => <tr><td class="k">{k}</td><td>{v}</td></tr>}
                    </For>
                  </table>
                </div>
              </Show>
            </div>
          )}
        </For>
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

const SQL_COLUMNS: Col<SqlExecutionInfo>[] = [
  { id: "id", header: LABELS.sql.id, kind: "number", accessor: (s) => s.id, width: 60 },
  { id: "status", header: LABELS.sql.status, kind: "status", accessor: (s) => s.status, width: 110 },
  { id: "description", header: LABELS.sql.description, accessor: (s) => s.description, width: 300 },
  { id: "submitted", header: LABELS.sql.submitted, kind: "date", accessor: (s) => s.submissionTime, width: 170 },
  { id: "duration", header: LABELS.sql.duration, kind: "duration", accessor: (s) => s.duration, width: 100 },
  { id: "running", header: LABELS.sql.runningJobs, accessor: (s) => s.runningJobIds.join(", "), width: 110 },
  { id: "succeeded", header: LABELS.sql.succeededJobs, accessor: (s) => s.successJobIds.join(", "), width: 120 },
  { id: "failed", header: LABELS.sql.failedJobs, accessor: (s) => s.failedJobIds.join(", "), width: 100 },
];

export function SqlPane(props: PaneProps) {
  const sql = sparkQuery<SqlExecutionInfo[]>(props.conn, "spark.sql", () => appParams(props.app), () => appDetailStaleMs(props.app));
  reportCount(props, "SQL", () => sql.data()?.length);
  return (
    <DataTable
      tableKey={`spark-sql:${props.conn().id}`}
      data={sql.data() ?? []}
      columns={SQL_COLUMNS}
      rowKey={(s) => String(s.id)}
      loading={sql.loading()}
      error={sql.error()}
      onRetry={sql.reload}
      emptyText="No SQL executions"
    />
  );
}
