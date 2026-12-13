import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import type { Connection } from "../../connections/types";
import { formatBytes, type SparkApplication } from "../../format";
import type { ExecutorSummary, JobData } from "../../spark/types";
import { state } from "../../store";
import { appParams, RUNNING_STALE_MS, sparkQuery } from "../spark/query";
import StageAnalysis from "./StageAnalysis";

interface Notebook {
  noteId: string;
  ids: string[];
  select: (id: string) => void;
}
const MAX_RECENT_JOBS = 30;

function Application(props: { server: Connection; app: SparkApplication; active: boolean; notebook: Notebook }) {
  const params = () => appParams(props.app);
  const jobs = sparkQuery<JobData[]>(() => props.server, "spark.jobs", params, RUNNING_STALE_MS);
  const executors = sparkQuery<ExecutorSummary[]>(() => props.server, "spark.executors", params, RUNNING_STALE_MS);
  const active = createMemo(() => (executors.data() ?? []).filter(e => e.active && e.id !== "driver"));
  const [onlyNote, setOnlyNote] = createSignal(false);
  const [performance, setPerformance] = createSignal(false);
  const positions = createMemo(() => new Map(props.notebook.ids.map((id, i) => [id, i + 1])));
  const linked = createMemo(() => (jobs.data() ?? []).map(job => {
    const fields = job.jobGroup?.split("|");
    const id = fields?.length === 4 && fields[0] === "zeppelin" && fields[2] === props.notebook.noteId
      ? fields[3] : undefined;
    return { job, id, number: id ? positions().get(id) : undefined };
  }));
  const displayed = createMemo(() => {
    if (!onlyNote()) return linked().filter(({ job }) => job.status === "RUNNING");
    return linked().filter(row => row.number !== undefined)
      .sort((a, b) => b.job.id - a.job.id).slice(0, MAX_RECENT_JOBS);
  });
  createEffect(() => {
    if (!props.active) return;
    const timer = setInterval(() => { jobs.poll(); executors.poll(); }, RUNNING_STALE_MS);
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
      <div class="segmented">
        <button classList={{ active: !performance() && !onlyNote() }} onClick={() => { setPerformance(false); setOnlyNote(false); }}>Running jobs</button>
        <button classList={{ active: !performance() && onlyNote() }} onClick={() => { setPerformance(false); setOnlyNote(true); }}>This note: last {MAX_RECENT_JOBS}</button>
        <button classList={{ active: performance() }} onClick={() => setPerformance(true)}>Performance</button>
      </div>
      <Show when={performance()}>
        <div><StageAnalysis server={props.server} app={props.app} active={props.active} /></div>
      </Show>
      <Show when={!performance() && jobs.data()}>
        <For each={displayed()} fallback={<div>{onlyNote() ? "No jobs matched this notebook." : "No running jobs reported."}</div>}>{({ job, id, number }) =>
          <div>
            <Show when={number}><button class="note-status-link" onClick={() => props.notebook.select(id!)}>Cell {number}</button>{" "}</Show>
            Job {job.id}: {job.name} | {job.status} | {job.numCompletedTasks} / {job.numTasks} tasks | Stages: {job.stageIds.join(", ")}
          </div>
        }</For>
      </Show>
    </div>
  );
}

function Applications(props: { server: Connection; active: boolean; notebook: Notebook }) {
  const apps = sparkQuery<SparkApplication[]>(() => props.server, "spark.applications", () => ({ status: "running" }), RUNNING_STALE_MS);
  const [id, setId] = createSignal("");
  const selected = createMemo(() => apps.data()?.find(a => a.id === id()));
  createEffect(() => {
    if (!props.active) return;
    const timer = setInterval(apps.poll, RUNNING_STALE_MS);
    onCleanup(() => clearInterval(timer));
  });
  return <>
    <select aria-label="Running application" value={id()} onChange={e => setId(e.currentTarget.value)}>
      <option value="">{apps.loading() ? "Loading..." : apps.data()?.length ? "Choose a running application" : "No running applications"}</option>
      <For each={apps.data()}>{app => <option value={app.id}>{app.name} ({app.id})</option>}</For>
    </select>
    <Show when={apps.error()}><span class="error-banner">{apps.error()}</span></Show>
    <Show when={selected()?.id} keyed>{_id => <Application server={props.server} app={selected()!} active={props.active} notebook={props.notebook} />}</Show>
  </>;
}

export default function SparkActivity(props: Notebook & { active: boolean; close: () => void }) {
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
          <Applications server={server} active={props.active} notebook={props} />
        }</Show>
      </Show>
    </section>
  );
}
