import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import type { Connection } from "../../connections/types";
import { formatBytes, formatDuration, formatUsage, type SparkApplication } from "../../format";
import type { ExecutorSummary, JobData } from "../../spark/types";
import { state } from "../../store";
import { appParams, RUNNING_STALE_MS, sparkQuery } from "../spark/query";
import PanelHeader from "../../components/PanelHeader";
import { StatusLabel } from "../../components/StatusIcon";
import SummaryStrip from "../../components/SummaryStrip";
import StageAnalysis from "./StageAnalysis";

interface Notebook {
  noteId: string;
  ids: string[];
  select: (id: string) => void;
}
const MAX_RECENT_JOBS = 30;
const MAX_EXECUTORS = 20;
const rankings = {
  "Failed tasks": (e: ExecutorSummary) => e.failedTasks,
  "Storage used": (e: ExecutorSummary) => e.maxMemory > 0 ? e.memoryUsed / e.maxMemory : -1,
  "GC time": (e: ExecutorSummary) => e.totalGCTime ?? 0,
  "Shuffle read": (e: ExecutorSummary) => e.totalShuffleRead ?? 0,
  "Shuffle write": (e: ExecutorSummary) => e.totalShuffleWrite ?? 0,
};

function Executors(props: { data: ExecutorSummary[] }) {
  const [rank, setRank] = createSignal<keyof typeof rankings>("Failed tasks");
  const [removed, setRemoved] = createSignal(false);
  const workers = createMemo(() => {
    const value = rankings[rank()];
    return props.data.filter(e => e.id !== "driver" && (!removed() || !e.active)).sort((a, b) => value(b) - value(a));
  });
  return <>
    <div class="note-nav-controls">
      <label>Rank executors by <select value={rank()} onChange={e => setRank(e.currentTarget.value as keyof typeof rankings)}>
        <For each={Object.keys(rankings)}>{key => <option>{key}</option>}</For>
      </select></label>
      <label><input type="checkbox" checked={removed()} onChange={e => setRemoved(e.currentTarget.checked)} />Removed only</label>
      <span>Showing {Math.min(workers().length, MAX_EXECUTORS)} of {workers().length} workers. Storage is not total heap use.</span>
    </div>
    <Show when={workers().length}>
      <div class="table-wrap"><table class="data">
        <thead><tr>
          <th>Executor</th><th>Address</th><th>State</th><th class="num">Failed tasks</th><th class="num">Storage</th>
          <th class="num">GC</th><th class="num">Task time</th><th class="num">Shuffle read</th><th class="num">Shuffle write</th>
        </tr></thead>
        <tbody><For each={workers().slice(0, MAX_EXECUTORS)}>{e => <tr>
          <td>{e.id}</td>
          <td>{e.address}</td>
          <td>
            <StatusLabel status={e.active ? "Active" : "Removed"} />
            <Show when={!e.active && e.removeReason}><div class="cell-note">{e.removeReason}</div></Show>
          </td>
          <td class="num">{e.failedTasks}</td>
          <td class="num">{formatUsage(e.memoryUsed, e.maxMemory, formatBytes)}
            {e.maxMemory > 0 && ` (${Math.round(100 * e.memoryUsed / e.maxMemory)}%)`}</td>
          <td class="num">{formatDuration(e.totalGCTime)}</td>
          <td class="num">{formatDuration(e.totalDuration)}</td>
          <td class="num">{formatBytes(e.totalShuffleRead)}</td>
          <td class="num">{formatBytes(e.totalShuffleWrite)}</td>
        </tr>}</For></tbody>
      </table></div>
    </Show>
  </>;
}

function Application(props: { server: Connection; app: SparkApplication; active: boolean; notebook: Notebook }) {
  const params = () => appParams(props.app);
  const jobs = sparkQuery<JobData[]>(() => props.server, "spark.jobs", params, RUNNING_STALE_MS);
  const executors = sparkQuery<ExecutorSummary[]>(() => props.server, "spark.executors", params, RUNNING_STALE_MS);
  const active = createMemo(() => (executors.data() ?? []).filter(e => e.active && e.id !== "driver"));
  const totals = createMemo(() => {
    const sum = (value: (e: ExecutorSummary) => number) => active().reduce((n, e) => n + value(e), 0);
    return [
      { label: "Active executors", value: String(active().length) },
      { label: "Active tasks", value: String(sum(e => e.activeTasks)) },
      { label: "Failed tasks", value: String(sum(e => e.failedTasks)) },
      { label: "Storage used", value: formatBytes(sum(e => e.memoryUsed)) },
    ];
  });
  const [tab, setTab] = createSignal("Running jobs");
  const noteTab = `This note: last ${MAX_RECENT_JOBS}`;
  const onlyNote = () => tab() === noteTab;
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
        <SummaryStrip metrics={totals()} />
      </Show>
      <div class="segmented">
        <For each={["Running jobs", noteTab, "Performance", "Executors"]}>{name =>
          <button classList={{ active: tab() === name }} onClick={() => setTab(name)}>{name}</button>
        }</For>
      </div>
      <Show when={tab() === "Executors" && executors.data()}>{data => <Executors data={data()} />}</Show>
      <Show when={tab() === "Performance"}>
        <div><StageAnalysis server={props.server} app={props.app} active={props.active} /></div>
      </Show>
      <Show when={(onlyNote() || tab() === "Running jobs") && jobs.data()}>
        <Show when={displayed().length} fallback={<div>{onlyNote() ? "No jobs matched this notebook." : "No running jobs reported."}</div>}>
          <div class="table-wrap"><table class="data">
            <thead><tr><th>Cell</th><th>Job</th><th>Status</th><th class="num">Tasks</th><th>Stages</th></tr></thead>
            <tbody><For each={displayed()}>{({ job, id, number }) => <tr>
              <td><Show when={number}>
                <button class="note-status-link link-button" onClick={() => props.notebook.select(id!)}>Cell {number}</button>
              </Show></td>
              <td title={job.name}>{job.id}: {job.name}</td>
              <td><StatusLabel status={job.status} /></td>
              <td class="num">{job.numCompletedTasks} of {job.numTasks}</td>
              <td>{job.stageIds.join(", ")}</td>
            </tr>}</For></tbody>
          </table></div>
        </Show>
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
      <For each={apps.data()}>{app => <option value={app.id} selected={app.id === id()}>{app.name} ({app.id})</option>}</For>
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
    <section class="note-nav spark-activity" aria-label="Spark activity">
      <PanelHeader title="Spark activity" close={props.close} />
      <div class="note-nav-controls">
      <Show when={servers().length} fallback={<span>Add a Spark History connection to monitor applications.</span>}>
        <select aria-label="Spark History server" value={id()} onChange={e => setId(e.currentTarget.value)}>
          <option value="">Choose a server</option>
          <For each={servers()}>{server => <option value={server.id}>{server.name}</option>}</For>
        </select>
        <Show when={selected()} keyed>{server =>
          <Applications server={server} active={props.active} notebook={props} />
        }</Show>
      </Show>
      </div>
    </section>
  );
}
