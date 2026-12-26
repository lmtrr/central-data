import { createMemo, createSignal, For, Show } from "solid-js";
import { ColumnsChooser } from "../../components/ColumnsChooser";
import DataTable, { type Col } from "../../components/DataTable";
import DetailGrid from "../../components/DetailGrid";
import PaneHeader from "../../components/PaneHeader";
import Tabs from "../../components/Tabs";
import type { Connection } from "../../connections/types";
import { counted, formatBytes, formatDuration, formatDurationNs, formatTime, statusLabel, type SparkApplication } from "../../format";
import type { DagResult } from "../../spark/dag";
import { LABELS } from "../../spark/labels";
import type { ExecutorSummary, StageData, TaskData, TaskSummary } from "../../spark/types";
import DagView from "./DagView";
import { errorSummary } from "./failure";
import { hasLog, type PaneProps } from "./common";
import FailureReason from "./FailureReason";
import { detailQuery } from "./query";

interface StageQueryProps {
  conn: () => Connection;
  app: SparkApplication;
  params: () => Record<string, unknown>;
}

const tasksTableKey = (conn: Connection) => `spark-tasks:${conn.id}`;

const TASK_COLUMNS: Col<TaskData>[] = [
  { id: "id", header: LABELS.task.id, kind: "number", accessor: (t) => t.id, width: 80 },
  { id: "index", header: LABELS.task.index, kind: "number", accessor: (t) => t.index, width: 70 },
  { id: "attempt", header: LABELS.task.attempt, kind: "number", accessor: (t) => t.attempt, width: 80, defaultHidden: true },
  { id: "status", header: LABELS.task.status, kind: "status", accessor: (t) => t.status, width: 100 },
  { id: "duration", header: LABELS.task.duration, kind: "duration", accessor: (t) => t.duration, width: 90 },
  { id: "error", header: LABELS.task.errorMessage, accessor: (t) => (t.errorMessage ? errorSummary(t.errorMessage) : null), width: 260 },
  { id: "launchTime", header: LABELS.task.launchTime, kind: "date", accessor: (t) => t.launchTime, width: 170 },
  { id: "executorId", header: LABELS.task.executorId, accessor: (t) => t.executorId, width: 100 },
  { id: "host", header: LABELS.task.host, accessor: (t) => t.host, width: 140 },
  { id: "input", header: LABELS.stage.input, kind: "bytes", accessor: (t) => t.taskMetrics?.inputMetrics?.bytesRead, width: 100 },
  {
    id: "shuffleRead", header: LABELS.stage.shuffleRead, kind: "bytes", width: 130,
    accessor: (t) => {
      const read = t.taskMetrics?.shuffleReadMetrics;
      return read && read.localBytesRead + read.remoteBytesRead;
    },
  },
  { id: "locality", header: LABELS.task.locality, accessor: (t) => t.locality && statusLabel(t.locality), width: 110, defaultHidden: true },
  { id: "speculative", header: LABELS.task.speculative, accessor: (t) => (t.speculative ? "Yes" : "No"), width: 90, defaultHidden: true },
];

const TASK_CHOICES = { first: "First tasks", slowest: "Slowest tasks", failed: "Failed tasks" } as const;
type TaskChoice = keyof typeof TASK_CHOICES;
// The sidecar asks for this number of tasks. See TASK_LIST_LENGTH.
const TASK_LIST_LENGTH = 500;

function StageTasks(props: StageQueryProps & { total: number; onLogOpen: PaneProps["onLogOpen"] }) {
  const [choice, setChoice] = createSignal<TaskChoice>("first");
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  const tasks = detailQuery<TaskData[]>(props, "spark.stage.tasks",
    () => ({ ...props.params(), ...(choice() === "first" ? {} : { tasks: choice() }) }));
  const executors = detailQuery<ExecutorSummary[]>(props, "spark.executors");
  const executorHasLog = (id: string) => (executors.data() ?? []).some((e) => e.id === id && hasLog(e));
  const selected = createMemo(() => tasks.data()?.find((t) => String(t.id) === selectedId()));
  const title = () => {
    const count = tasks.data()?.length;
    if (count === undefined) return "Tasks";
    return count < TASK_LIST_LENGTH ? counted(count, "task") : `${TASK_LIST_LENGTH} of ${Math.max(props.total, TASK_LIST_LENGTH)} tasks`;
  };
  return (
    <>
      <div class="toolbar">
        <select aria-label="Tasks to show" value={choice()} onChange={(e) => setChoice(e.currentTarget.value as TaskChoice)}>
          <For each={Object.entries(TASK_CHOICES)}>{([value, label]) => <option value={value}>{label}</option>}</For>
        </select>
        <span class="pane-title">{title()}</span>
      </div>
      <Show when={selected()?.errorMessage}>
        {(error) => <FailureReason title={`Task ${selected()!.id}`} text={error()} />}
      </Show>
      <DataTable
        tableKey={tasksTableKey(props.conn())}
        data={tasks.data() ?? []}
        columns={TASK_COLUMNS}
        rowKey={(t) => String(t.id)}
        loading={tasks.loading()}
        error={tasks.error()}
        onRetry={tasks.reload}
        emptyText={choice() === "failed" ? "No failed tasks" : "No tasks"}
        selectedKey={selectedId()}
        onSelect={(t) => setSelectedId(String(t.id))}
        rowMenu={(t) => [{
          label: "Open Executor Log",
          disabled: !executorHasLog(t.executorId),
          onClick: () => props.onLogOpen?.(t.executorId),
        }]}
        hideChooser
      />
    </>
  );
}

const QUANTILES = ["Min", "25%", "Median", "75%", "Max"];
const MEDIAN = 2;
const MAX = 4;
const SKEW_RATIO = 3;

const DISTRIBUTIONS: [string, (s: TaskSummary) => number[] | undefined, (value: number) => string][] = [
  ["Duration", (s) => s.duration, formatDuration],
  ["GC time", (s) => s.jvmGcTime, formatDuration],
  ["Scheduler delay", (s) => s.schedulerDelay, formatDuration],
  ["Input", (s) => s.inputMetrics?.bytesRead, formatBytes],
  ["Output", (s) => s.outputMetrics?.bytesWritten, formatBytes],
  ["Shuffle read", (s) => s.shuffleReadMetrics?.readBytes, formatBytes],
  ["Shuffle write", (s) => s.shuffleWriteMetrics?.writeBytes, formatBytes],
  ["Memory spill", (s) => s.memoryBytesSpilled, formatBytes],
  ["Disk spill", (s) => s.diskBytesSpilled, formatBytes],
  ["Peak memory", (s) => s.peakExecutionMemory, formatBytes],
];

function skewRatio(values: number[]): number | undefined {
  const ratio = values[MEDIAN] > 0 ? values[MAX] / values[MEDIAN] : 0;
  return ratio >= SKEW_RATIO ? ratio : undefined;
}

function TaskDistribution(props: StageQueryProps) {
  const summary = detailQuery<TaskSummary | null>(props, "spark.stage.summary", props.params);
  const rows = createMemo(() => {
    const data = summary.data();
    if (!data) return [];
    return DISTRIBUTIONS.flatMap(([label, read, format]) => {
      const values = read(data);
      return values?.some((v) => v > 0) ? [{ label, cells: values.map(format), skew: skewRatio(values) }] : [];
    });
  });
  return (
    <div class="kv-grid task-distribution" style={{ flex: 1 }}>
      <Show when={summary.error()}>
        <div class="error-banner"><span class="msg">{summary.error()}</span><button onClick={summary.reload}>Retry</button></div>
      </Show>
      <Show when={rows().length > 0} fallback={<div class="nothing">{summary.loading() ? "Loading…" : "No task metrics"}</div>}>
        <table>
          <thead><tr><th>Metric</th><For each={QUANTILES}>{(name) => <th>{name}</th>}</For></tr></thead>
          <tbody>
            <For each={rows()}>
              {(row) => (
                <tr>
                  <td class="k">{row.label}</td>
                  <For each={row.cells}>
                    {(cell, i) => (
                      <td classList={{ skewed: i() === MAX && row.skew !== undefined }}
                        title={i() === MAX && row.skew ? `${row.skew.toFixed(1)} times the median` : undefined}>{cell}</td>
                    )}
                  </For>
                </tr>
              )}
            </For>
          </tbody>
        </table>
        <Show when={rows().find((row) => row.skew && row.label !== "Scheduler delay" && row.label !== "GC time")}>
          {(row) => <p class="hint-line">Possible skew: {row().label} of the largest task is {row().skew!.toFixed(1)} times the median.</p>}
        </Show>
      </Show>
    </div>
  );
}

const STATUSES_WITHOUT_GRAPH = new Set(["SKIPPED", "PENDING"]);

type MetricKind = "number" | "bytes" | "ns" | "ms" | "date" | "text";

const STAGE_METRIC_KEYS: [keyof StageData, string, MetricKind][] = [
  ["description", LABELS.stage.description, "text"],
  ["attemptId", LABELS.stage.attemptId, "number"],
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

export default function StageDetail(props: {
  conn: () => Connection;
  app: SparkApplication;
  stage: StageData;
  onStageClick?: PaneProps["onStageClick"];
  onLogOpen?: PaneProps["onLogOpen"];
}) {
  const [tab, setTab] = createSignal("Metrics");
  const stageParams = () => ({
    stageId: String(props.stage.id),
    stageAttemptId: String(props.stage.attemptId),
  });
  const hasGraph = () => !STATUSES_WITHOUT_GRAPH.has(props.stage.status);
  const dag = detailQuery<DagResult>(props, "spark.dag.stage", stageParams, () => tab() === "DAG" && hasGraph());
  const metricRows = createMemo(() =>
    STAGE_METRIC_KEYS.map(([key, label, kind]): [string, string] =>
      [label, formatMetric(props.stage[key], kind)]),
  );
  return (
    <div style={{ display: "flex", "flex-direction": "column", flex: 1, "min-height": 0, "min-width": 0 }}>
      <PaneHeader
        closable
        right={<Show when={tab() === "Tasks"}><ColumnsChooser tableKey={tasksTableKey(props.conn())} /></Show>}
      >
        <Tabs tabs={["Metrics", "Distribution", "Tasks", "DAG"]} active={tab()} onSelect={setTab} />
      </PaneHeader>
      <Show when={props.stage.failureReason}>
        {(reason) => <FailureReason title="Failure" text={reason()} />}
      </Show>
      <Show when={tab() === "Metrics"}>
        <DetailGrid rows={metricRows()} />
      </Show>
      <Show when={tab() === "Distribution"}>
        <TaskDistribution conn={props.conn} app={props.app} params={stageParams} />
      </Show>
      <Show when={tab() === "Tasks"}>
        <StageTasks conn={props.conn} app={props.app} params={stageParams}
          total={props.stage.numTasks} onLogOpen={props.onLogOpen} />
      </Show>
      <Show when={tab() === "DAG"}>
        <Show when={hasGraph()} fallback={<div class="nothing">Spark has no graph for a stage that did not start.</div>}>
          <DagView
            dag={dag.data()}
            loading={dag.loading()}
            error={dag.error()}
            onRetry={dag.reload}
            onStageClick={() => props.onStageClick?.(props.stage.id, props.stage.attemptId)}
          />
        </Show>
      </Show>
    </div>
  );
}
