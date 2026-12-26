import { createMemo, createSignal, For, Show } from "solid-js";
import PanelHeader from "../../components/PanelHeader";
import Segmented from "../../components/Segmented";
import StatusIcon from "../../components/StatusIcon";
import { counted, formatDuration, statusLabel } from "../../format";
import { formatRunTime, type RunRecord } from "../../zeppelin/execution";
import { parseZeppelinDate } from "../../zeppelin/serverDate";
import ServerTime from "./ServerTime";

const MIN_PRIOR_SUCCESSES = 3;
// Zeppelin gives whole seconds.
const NO_CHANGE = "±0 s";
const RUN_LABELS: Record<string, string> = { FINISHED: "Finished", ERROR: "Failed", ABORT: "Stopped" };
const HINTS: Record<string, string> = {
  Timeline: "Overlaps count other visible runs",
  "By cell": "Times for successful runs only",
  "Above median": `Successes above the median of at least ${MIN_PRIOR_SUCCESSES} earlier successes in this cell. Code can change.`,
};

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const clockOf = (value: string) => parseZeppelinDate(value) ?? Date.parse(value);

function interval(run: RunRecord) {
  const start = clockOf(run.started);
  return { run, start, end: start + run.duration };
}

function timeline(runs: RunRecord[]) {
  const intervals = runs.map(interval).sort((a, b) => a.start - b.start);
  const origin = intervals[0].start;
  const span = Math.max(...intervals.map(i => i.end)) - origin;
  const percent = (ms: number) => `${span ? ms / span * 100 : 0}%`;
  const bars = intervals.map(({ run, start, end }) => ({
    run, offset: percent(start - origin), width: percent(run.duration),
    overlaps: intervals.filter(i => i.run !== run && Math.max(start, i.start) < Math.min(end, i.end)).length,
  }));
  return { span, bars };
}

function RunStatus(props: { status: string }) {
  return <span class="status-cell">
    <StatusIcon status={props.status} />{RUN_LABELS[props.status] ?? statusLabel(props.status)}
  </span>;
}

const MODES = ["Recent", "Slowest", "Errors", "Stopped", "Timeline", "By cell", "Above median"] as const;
type Mode = (typeof MODES)[number];

export default function RunHistory(props: {
  runs: RunRecord[];
  server?: string;
  ids: string[];
  label?: (id: string) => string;
  select: (id: string) => void;
  close: () => void;
  keep?: boolean;
  toggle?: (enabled: boolean) => void;
}) {
  const [mode, setMode] = createSignal<Mode>("Recent");
  const [cell, setCell] = createSignal("");
  const positions = createMemo(() => new Map(props.ids.map((id, i) => [id, i + 1])));
  const filtered = createMemo(() => cell() ? props.runs.filter(run => positions().get(run.id) === Number(cell())) : props.runs);
  const groups = createMemo(() => {
    const groups = new Map<string, RunRecord[]>();
    for (const run of filtered()) {
      const group = groups.get(run.id) ?? [];
      group.push(run);
      groups.set(run.id, group);
    }
    return groups;
  });
  const slower = createMemo(() => {
    const labels = new Map<RunRecord, string>();
    if (mode() !== "Above median") return labels;
    for (const runs of groups().values()) {
      const successes = runs.filter(r => r.status === "FINISHED").map(interval);
      for (const { run, start } of successes) {
        const prior = successes.filter(i => i.run !== run && i.end <= start);
        if (prior.length < MIN_PRIOR_SUCCESSES) continue;
        const baseline = median(prior.map(i => i.run.duration));
        if (run.duration > baseline) labels.set(run, `Median ${formatDuration(baseline)} of ${prior.length} earlier successes`);
      }
    }
    return labels;
  });
  const rows = createMemo(() => {
    const runs = filtered();
    if (mode() === "Above median") return runs.filter(r => slower().has(r));
    if (mode() === "Slowest") return [...runs].sort((a, b) => b.duration - a.duration);
    if (mode() === "Stopped") return runs.filter(r => r.status === "ABORT");
    return mode() === "Errors" ? runs.filter(r => r.status === "ERROR") : runs;
  });
  const chart = createMemo(() => mode() === "Timeline" && rows().length ? timeline(rows()) : undefined);
  const changes = createMemo(() => {
    const prior = new Map<string, number>();
    const delta = new Map<RunRecord, string>();
    for (const run of [...props.runs].reverse()) {
      if (run.status !== "FINISHED") continue;
      const last = prior.get(run.id);
      if (last !== undefined) {
        const diff = run.duration - last;
        delta.set(run, diff ? `${diff < 0 ? "-" : "+"}${formatDuration(Math.abs(diff))}` : NO_CHANGE);
      }
      prior.set(run.id, run.duration);
    }
    return delta;
  });
  const cellName = (id: string) => <span class="run-cell" title={props.label?.(id)}>
    Cell {positions().get(id)}<Show when={props.label?.(id)}>{label => <>{" "}<span class="run-title">{label()}</span></>}</Show>
  </span>;
  return (
    <section class="note-nav" aria-label="Run history">
      <PanelHeader title="Run history" close={props.close}>
        <Segmented label="View of the runs" choices={MODES} value={mode()} onPick={setMode} />
      </PanelHeader>
      <div class="note-nav-controls">
        <input class="cell-filter" type="number" min="1" placeholder="All cells" aria-label="Filter by cell number"
          value={cell()} onInput={e => setCell(e.currentTarget.value)} />
        <Show when={props.toggle}>
          <label title="Save up to 100 cell IDs, times and statuses. Uncheck to remove the local copy.">
            <input type="checkbox" checked={props.keep} onChange={e => props.toggle?.(e.currentTarget.checked)} />Keep run times on this device
          </label>
        </Show>
        <span class="run-count">{counted(rows().length, "run")}</span>
        <span class="panel-note">{HINTS[mode()] ?? "Change from previous success in this cell"}</span>
      </div>
      <div class="note-hits">
        <Show when={chart()}>{data => <>
          <small>First start to last finish: {formatDuration(data().span)}</small>
          <For each={data().bars}>{bar =>
            <button class="note-hit run-row timeline" onClick={() => props.select(bar.run.id)} title={`${bar.run.started} to ${bar.run.finished}`}>
              <RunStatus status={bar.run.status} />
              {cellName(bar.run.id)}
              <span class="run-track" aria-hidden="true"><i style={{ "margin-left": bar.offset, width: bar.width }} /></span>
              <span class="run-number">{formatRunTime(bar.run.duration)}</span>
              <span class="run-number">Overlaps: {bar.overlaps}</span>
              <ServerTime class="run-time" server={props.server} clock={clockOf(bar.run.started)} />
            </button>
          }</For>
        </>}</Show>
        <Show when={mode() === "By cell"}>
          <For each={[...groups()]}>{([id, runs]) => {
            const times = runs.filter(r => r.status === "FINISHED").map(r => r.duration);
            return <button class="note-hit run-row by-cell" onClick={() => props.select(id)}>
              {cellName(id)}
              <span>{times.length} of {runs.length} successful</span>
              <Show when={times.length} fallback={<span class="run-number">No successful runs</span>}>
                <span class="run-number">Median {formatDuration(median(times))}</span>
                <span class="run-number">Max {formatDuration(Math.max(...times))}</span>
              </Show>
            </button>;
          }}</For>
        </Show>
        <Show when={!rows().length}><div>No matching runs with start and end times.</div></Show>
        <Show when={mode() !== "Timeline" && mode() !== "By cell"}>
          <For each={rows()}>{run =>
            <button class="note-hit run-row" classList={{ "above-median": mode() === "Above median" }} onClick={() => props.select(run.id)}>
              <RunStatus status={run.status} />
              {cellName(run.id)}
              <span class="run-number">{formatRunTime(run.duration)}</span>
              <span class="run-number">{mode() === "Above median" ? slower().get(run) : changes().get(run)}</span>
              <ServerTime class="run-time" server={props.server} clock={clockOf(run.finished)} />
            </button>
          }</For>
        </Show>
      </div>
    </section>
  );
}
