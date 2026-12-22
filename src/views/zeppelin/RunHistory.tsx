import { createMemo, createSignal, For, Show } from "solid-js";
import PanelHeader from "../../components/PanelHeader";
import { formatDuration } from "../../format";
import { formatRunTime, type RunRecord } from "../../zeppelin/execution";
import { parseZeppelinDate } from "../../zeppelin/helpers";

const MIN_PRIOR_SUCCESSES = 3;

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function interval(run: RunRecord) {
  const start = parseZeppelinDate(run.started) ?? Date.parse(run.started);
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

export default function RunHistory(props: {
  runs: RunRecord[];
  ids: string[];
  select: (id: string) => void;
  close: () => void;
  keep?: boolean;
  toggle?: (enabled: boolean) => void;
}) {
  const [mode, setMode] = createSignal("Recent");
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
        if (run.duration > baseline) labels.set(run, `Median of ${prior.length} prior successes: ${formatDuration(baseline)}`);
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
        delta.set(run, ` (${diff < 0 ? "-" : "+"}${formatDuration(Math.abs(diff))})`);
      }
      prior.set(run.id, run.duration);
    }
    return delta;
  });
  return (
    <section class="note-nav" aria-label="Run history">
      <PanelHeader title="Run history" close={props.close}>
        <div class="segmented"><For each={["Recent", "Slowest", "Errors", "Stopped", "Timeline", "By cell", "Above median"]}>{m =>
          <button classList={{ active: mode() === m }} onClick={() => setMode(m)}>{m}</button>
        }</For></div>
      </PanelHeader>
      <div class="note-nav-controls">
        <input class="result-page" type="number" min="1" placeholder="All cells" aria-label="Filter by cell number"
          value={cell()} onInput={e => setCell(e.currentTarget.value)} />
        <Show when={props.toggle}>
          <label title="Save up to 100 cell IDs, times and statuses. Uncheck to remove the local copy.">
            <input type="checkbox" checked={props.keep} onChange={e => props.toggle?.(e.currentTarget.checked)} />Keep run times on this device
          </label>
        </Show>
        <span class="panel-note">{rows().length} runs | {mode() === "Timeline" ? "Overlaps count other visible runs" :
          mode() === "By cell" ? "Times for successful runs only" :
          mode() === "Above median" ? `Successes above the median of at least ${MIN_PRIOR_SUCCESSES} prior successes in this cell. Code can change.` :
          "Change from previous success in this cell"}</span>
      </div>
      <div class="note-hits">
        <Show when={chart()}>{data => <>
          <small>First start to last finish: {formatDuration(data().span)}</small>
          <For each={data().bars}>{bar =>
            <button class="note-hit" onClick={() => props.select(bar.run.id)} title={`${bar.run.started} to ${bar.run.finished}`}>
              <span>Cell {positions().get(bar.run.id)}</span>
              <span aria-hidden="true" style={{ width: "32%", background: "var(--border)", "line-height": "8px" }}>
                <i style={{ display: "block", height: "8px", background: "var(--accent)", "margin-left": bar.offset, width: bar.width }} />
              </span>
              {" "}{bar.run.status} | {formatRunTime(bar.run.duration)} | Overlaps: {bar.overlaps} | {bar.run.started}
            </button>
          }</For>
        </>}</Show>
        <Show when={mode() === "By cell"}>
          <For each={[...groups()]}>{([id, runs]) => {
            const times = runs.filter(r => r.status === "FINISHED").map(r => r.duration);
            return <button class="note-hit" onClick={() => props.select(id)}>
              <span>Cell {positions().get(id)}</span>
              {times.length}/{runs.length} successful | {times.length ?
                `Median ${formatDuration(median(times))} | Max ${formatDuration(Math.max(...times))}` : "No successful runs"}
            </button>;
          }}</For>
        </Show>
        <Show when={!rows().length}><div>No matching runs with start and end times.</div></Show>
        <Show when={mode() !== "Timeline" && mode() !== "By cell"}>
          <For each={rows()}>{run =>
            <button class="note-hit" onClick={() => props.select(run.id)}>
              <span>Cell {positions().get(run.id)}</span>
              {run.status} | {formatRunTime(run.duration)}
              {mode() === "Above median" ? ` | ${slower().get(run)}` : changes().get(run)}
              {" | "}{run.finished}
            </button>
          }</For>
        </Show>
      </div>
    </section>
  );
}
