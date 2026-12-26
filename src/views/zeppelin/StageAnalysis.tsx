import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import type { Connection } from "../../connections/types";
import { formatBytes, formatDuration, formatDurationNs, type SparkApplication } from "../../format";
import type { StageData, TaskData } from "../../spark/types";
import ErrorBanner from "../../components/ErrorBanner";
import { StatusLabel } from "../../components/StatusIcon";
import { appParams, RUNNING_STALE_MS, sparkQuery } from "../spark/query";

const LIMIT = 10;
const SLOW_RATIO = 3;
const MIN_TASKS = 5;
interface StageMetric {
  header?: string;
  value: (stage: StageData) => number | undefined;
  format: (value: number | undefined) => string;
}
const metrics = {
  "Executor time": { value: s => s.executorRunTime, format: formatDuration },
  "Shuffle read": { value: s => s.shuffleReadBytes, format: formatBytes },
  "Shuffle write": { value: s => s.shuffleWriteBytes, format: formatBytes },
  "Shuffle fetch wait": { header: "Fetch wait", value: s => s.shuffleFetchWaitTime, format: formatDuration },
  "Shuffle write time": { header: "Write time", value: s => s.shuffleWriteTime, format: formatDurationNs },
  "GC time": { header: "GC", value: s => s.jvmGcTime, format: formatDuration },
  "Disk spill": { value: s => s.diskBytesSpilled, format: formatBytes },
  "Failed tasks": { value: s => s.numFailedTasks, format: count => String(count ?? 0) },
} satisfies Record<string, StageMetric>;
type Metric = keyof typeof metrics;
const columns = Object.entries<StageMetric>(metrics);
const COLUMN_COUNT = columns.length + 3;
type Source = { server: Connection; app: SparkApplication; active: boolean };

function partitionSkew(tasks: TaskData[]) {
  const bytes = new Map<number, number>();
  for (const task of tasks) {
    if (task.status !== "SUCCESS" || !Number.isInteger(task.index)) continue;
    const metrics = task.taskMetrics;
    const shuffle = metrics?.shuffleReadMetrics;
    if (!metrics?.inputMetrics && !shuffle) continue;
    const size = (metrics?.inputMetrics?.bytesRead ?? 0) + (shuffle?.localBytesRead ?? 0) + (shuffle?.remoteBytesRead ?? 0);
    if (Number.isFinite(size) && size >= 0) bytes.set(task.index, size);
  }
  if (bytes.size < MIN_TASKS) return;
  const sorted = [...bytes].sort((a, b) => a[1] - b[1]);
  const median = (sorted[Math.floor(bytes.size / 2)][1] + sorted[Math.floor((bytes.size - 1) / 2)][1]) / 2;
  const [partition, largest] = sorted.at(-1)!;
  if (largest > 0 && largest >= median * SLOW_RATIO) return { partition, largest, median };
}

function TaskTiming(props: Source & { stage: StageData }) {
  const tasks = sparkQuery<TaskData[]>(() => props.server, "spark.stage.tasks", () => ({
    ...appParams(props.app), stageId: String(props.stage.id), stageAttemptId: String(props.stage.attemptId),
  }), RUNNING_STALE_MS, () => props.active);
  const skew = createMemo(() => partitionSkew(tasks.data() ?? []));
  const timing = createMemo(() => {
    const completed = (tasks.data() ?? []).filter(t => t.status === "SUCCESS" && Number.isFinite(t.duration) && t.duration > 0)
      .sort((a, b) => a.duration - b.duration);
    const count = completed.length;
    if (!count) return;
    const mid = Math.floor(count / 2);
    const median = (completed[mid].duration + completed[Math.floor((count - 1) / 2)].duration) / 2;
    const slowest = completed[count - 1];
    return { count, median, slowest, ratio: slowest.duration / median };
  });
  return (
    <div class="stage-timing">
      <Show when={tasks.loading()}>Loading task times…</Show>
      <ErrorBanner error={tasks.error()} onRetry={tasks.reload} />
      <Show when={tasks.data()}>
        <Show when={skew()}>{s => <div>Possible skew: partition {s().partition} read {formatBytes(s().largest)}
          {" "}of input and shuffle data. Sample median: {formatBytes(s().median)}.</div>}</Show>
        <Show when={timing()} fallback="No successful tasks with positive durations in this sample.">{sample => <>
          {sample().count} timed successes in {tasks.data()!.length} returned attempts (limit 500).
          {" "}Median {formatDuration(sample().median)}. Slowest: task {sample().slowest.id} on executor {sample().slowest.executorId}
          {" "}at {formatDuration(sample().slowest.duration)} ({sample().ratio.toFixed(1)}x median).
          <Show when={sample().count >= MIN_TASKS && sample().ratio >= SLOW_RATIO}>
            <strong> Check this task for uneven partitions or executor delays.</strong>
          </Show>
        </>}</Show>
      </Show>
      <button disabled={tasks.loading()} onClick={tasks.reload}>Refresh tasks</button>
    </div>
  );
}

export default function StageAnalysis(props: Source) {
  const stages = sparkQuery<StageData[]>(() => props.server, "spark.stages", () => appParams(props.app),
    RUNNING_STALE_MS, () => props.active);
  const [metric, setMetric] = createSignal<Metric>("Executor time");
  const [selected, setSelected] = createSignal("");
  const key = (s: StageData) => `${s.id}.${s.attemptId}`;
  const ranked = createMemo(() => {
    const value = (s: StageData) => metrics[metric()].value(s) ?? 0;
    return (stages.data() ?? []).filter(s => value(s) > 0).sort((a, b) => value(b) - value(a)).slice(0, LIMIT);
  });
  const byKey = createMemo(() => new Map(ranked().map(s => [key(s), s])));
  createEffect(() => {
    if (!props.active) return;
    const timer = setInterval(stages.poll, RUNNING_STALE_MS);
    onCleanup(() => clearInterval(timer));
  });
  return <>
    <div class="note-nav-controls">
      <label>Rank stages by <select value={metric()} onChange={e => setMetric(e.currentTarget.value as Metric)}>
        <For each={Object.keys(metrics)}>{label => <option>{label}</option>}</For>
      </select></label>
      <span>Top {LIMIT} attempts in this application. Executor time is the sum across tasks.</span>
      <Show when={stages.loading()}><span>Loading stages…</span></Show>
    </div>
    <ErrorBanner error={stages.error()} onRetry={stages.reload} />
    <Show when={stages.data()}>
      <Show when={ranked().length} fallback={<div>No positive values for this metric.</div>}>
        <div class="table-wrap"><table class="data">
          <thead><tr>
            <th>Stage</th><th>Name</th><th>Status</th>
            <For each={columns}>{([name, column]) =>
              <th class="num" aria-sort={metric() === name ? "descending" : undefined}>
                {column.header ?? name}<Show when={metric() === name}><span class="sort">↓</span></Show>
              </th>
            }</For>
          </tr></thead>
          {/* A poll gives new stage objects. The keys stay, so an open row stays mounted. */}
          <tbody><For each={[...byKey().keys()]}>{id => {
            const stage = () => byKey().get(id)!;
            const open = () => selected() === id;
            return <>
              <tr>
                <td><button class="note-status-link link-button" aria-expanded={open()}
                  onClick={() => setSelected(open() ? "" : id)}>Stage {id}</button></td>
                <td title={stage().name}>{stage().name}</td>
                <td><StatusLabel status={stage().status} tone={stage().status === "ACTIVE" ? "running" : undefined} /></td>
                <For each={columns}>{([, column]) => <td class="num">{column.format(column.value(stage()))}</td>}</For>
              </tr>
              <Show when={stage().failureReason || open()}>
                <tr class="stage-detail"><td colSpan={COLUMN_COUNT}>
                  <Show when={stage().failureReason}><div class="error-banner"><span class="msg">{stage().failureReason}</span></div></Show>
                  <Show when={open()}><TaskTiming {...props} stage={stage()} /></Show>
                </td></tr>
              </Show>
            </>;
          }}</For></tbody>
        </table></div>
      </Show>
    </Show>
  </>;
}
