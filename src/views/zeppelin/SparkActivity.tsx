import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import type { Connection } from "../../connections/types";
import { formatBytes, type SparkApplication } from "../../format";
import type { ExecutorSummary, JobData } from "../../spark/types";
import { state } from "../../store";
import { appParams, RUNNING_STALE_MS, sparkQuery } from "../spark/query";

function Application(props: { server: Connection; app: SparkApplication; active: boolean }) {
  const params = () => appParams(props.app);
  const jobs = sparkQuery<JobData[]>(() => props.server, "spark.jobs", params, RUNNING_STALE_MS);
  const executors = sparkQuery<ExecutorSummary[]>(() => props.server, "spark.executors", params, RUNNING_STALE_MS);
  const active = createMemo(() => (executors.data() ?? []).filter(e => e.active && e.id !== "driver"));
  const running = createMemo(() => (jobs.data() ?? []).filter(job => job.status === "RUNNING"));
  createEffect(() => {
    if (!props.active) return;
    const timer = setInterval(() => { jobs.reload(); executors.reload(); }, RUNNING_STALE_MS);
    onCleanup(() => clearInterval(timer));
  });
  return (
    <div class="spark-summary">
      <Show when={jobs.error() || executors.error()}><div class="error-banner">{jobs.error() || executors.error()}</div></Show>
      <Show when={executors.data()}>
        <div>{active().length} active executors | {active().reduce((n, e) => n + e.activeTasks, 0)} active tasks
          {" | "}{active().reduce((n, e) => n + e.failedTasks, 0)} failed tasks
          {" | "}{formatBytes(active().reduce((n, e) => n + e.memoryUsed, 0))} storage used</div>
      </Show>
      <Show when={jobs.data()}>
        <For each={running()} fallback={<span>No running jobs reported.</span>}>{job =>
          <div>Job {job.id}: {job.name} | {job.numCompletedTasks} / {job.numTasks} tasks | Stages: {job.stageIds.join(", ")}</div>
        }</For>
      </Show>
    </div>
  );
}

function Applications(props: { server: Connection; active: boolean }) {
  const apps = sparkQuery<SparkApplication[]>(() => props.server, "spark.applications", () => ({ status: "running" }), RUNNING_STALE_MS);
  const [id, setId] = createSignal("");
  const selected = createMemo(() => apps.data()?.find(a => a.id === id()));
  createEffect(() => {
    if (!props.active) return;
    const timer = setInterval(apps.reload, RUNNING_STALE_MS);
    onCleanup(() => clearInterval(timer));
  });
  return <>
    <select aria-label="Running application" value={id()} onChange={e => setId(e.currentTarget.value)}>
      <option value="">{apps.loading() ? "Loading..." : apps.data()?.length ? "Choose a running application" : "No running applications"}</option>
      <For each={apps.data()}>{app => <option value={app.id}>{app.name} ({app.id})</option>}</For>
    </select>
    <Show when={apps.error()}><span class="error-banner">{apps.error()}</span></Show>
    <Show when={selected()}>{app => <Application server={props.server} app={app()} active={props.active} />}</Show>
  </>;
}

export default function SparkActivity(props: { active: boolean; close: () => void }) {
  const servers = createMemo(() => state.connections.filter(c => c.type === "spark-history" && c.enabled !== false && c.url));
  const [id, setId] = createSignal("");
  const selected = createMemo(() => servers().find(c => c.id === id()));
  return (
    <section class="note-nav note-nav-controls spark-activity" aria-label="Spark activity">
      <strong>Spark activity</strong>
      <button onClick={props.close}>Close</button>
      <Show when={servers().length} fallback={<span>Add a Spark History connection to monitor applications.</span>}>
        <select aria-label="Spark History server" value={id()} onChange={e => setId(e.currentTarget.value)}>
          <option value="">Choose a server</option>
          <For each={servers()}>{server => <option value={server.id}>{server.name}</option>}</For>
        </select>
        <Show when={selected()} keyed>{server =>
          <Applications server={server} active={props.active} />
        }</Show>
      </Show>
    </section>
  );
}
