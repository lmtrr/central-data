import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import type { Connection } from "../../connections/types";
import { formatBytes, formatDuration, formatDurationNs, type SparkApplication } from "../../format";
import type { StageData, TaskData } from "../../spark/types";
import { appParams, RUNNING_STALE_MS, sparkQuery } from "../spark/query";

const LIMIT = 10;
const SLOW_RATIO = 3;
const MIN_TASKS = 5;
const metrics = {
  "Executor time": (s: StageData) => s.executorRunTime,
  "Shuffle read": (s: StageData) => s.shuffleReadBytes,
  "Shuffle write": (s: StageData) => s.shuffleWriteBytes,
  "Shuffle fetch wait": (s: StageData) => s.shuffleFetchWaitTime ?? 0,
  "Shuffle write time": (s: StageData) => s.shuffleWriteTime ?? 0,
  "GC time": (s: StageData) => s.jvmGcTime ?? 0,
  "Disk spill": (s: StageData) => s.diskBytesSpilled ?? 0,
  "Failed tasks": (s: StageData) => s.numFailedTasks ?? 0,
};
type Metric = keyof typeof metrics;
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
      <Show when={tasks.loading()}>Loading task times...</Show>
      <Show when={tasks.error()}><span class="error-banner">{tasks.error()}</span></Show>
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
    const value = metrics[metric()];
    return (stages.data() ?? []).filter(s => value(s) > 0).sort((a, b) => value(b) - value(a)).slice(0, LIMIT);
  });
  createEffect(() => {
    if (!props.active) return;
    const timer = setInterval(stages.poll, RUNNING_STALE_MS);
    onCleanup(() => clearInterval(timer));
  });
  return <>
    <label>Rank stages by <select value={metric()} onChange={e => setMetric(e.currentTarget.value as Metric)}>
      <For each={Object.keys(metrics)}>{label => <option>{label}</option>}</For>
    </select></label>
    <span> Top {LIMIT} attempts in this application. Executor time is the sum across tasks.</span>
    <Show when={stages.loading()}> Loading stages...</Show>
    <Show when={stages.error()}><div class="error-banner">{stages.error()}</div></Show>
    <Show when={stages.data()}>
      <For each={ranked()} fallback={<div>No positive values for this metric.</div>}>{stage =>
        <div class="stage-analysis">
          <button class="note-status-link" aria-expanded={selected() === key(stage)}
            onClick={() => setSelected(selected() === key(stage) ? "" : key(stage))}>Stage {key(stage)}</button>
          {" "}{stage.name} | {stage.status} | Executor time {formatDuration(stage.executorRunTime)}
          {" | "}Shuffle read {formatBytes(stage.shuffleReadBytes)} / write {formatBytes(stage.shuffleWriteBytes)}
          {" | "}Fetch wait {formatDuration(stage.shuffleFetchWaitTime)} | Write time {formatDurationNs(stage.shuffleWriteTime)}
          {" | "}GC {formatDuration(stage.jvmGcTime)}
          {" | "}Disk spill {formatBytes(stage.diskBytesSpilled)} | Failed tasks {stage.numFailedTasks ?? 0}
          <Show when={stage.failureReason}><div class="error-banner">{stage.failureReason}</div></Show>
          <Show when={selected() === key(stage)}><TaskTiming {...props} stage={stage} /></Show>
        </div>
      }</For>
    </Show>
  </>;
}
