import { createMemo, createSignal, For, Show } from "solid-js";
import { formatDuration } from "../../format";
import type { RunRecord } from "../../zeppelin/execution";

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
  const rows = createMemo(() => {
    const runs = cell() ? props.runs.filter(run => positions().get(run.id) === Number(cell())) : props.runs;
    if (mode() === "Slowest") return [...runs].sort((a, b) => b.duration - a.duration);
    if (mode() === "Stopped") return runs.filter(r => r.status === "ABORT");
    return mode() === "Errors" ? runs.filter(r => r.status === "ERROR") : runs;
  });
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
      <div class="note-nav-controls">
        <strong>Run history</strong>
        <Show when={props.toggle}>
          <label title="Save up to 100 cell IDs, times and statuses. Uncheck to remove the local copy.">
            <input type="checkbox" checked={props.keep} onChange={e => props.toggle?.(e.currentTarget.checked)} />Keep run times on this device
          </label>
        </Show>
        <input class="result-page" type="number" min="1" placeholder="All cells" aria-label="Filter by cell number"
          value={cell()} onInput={e => setCell(e.currentTarget.value)} />
        <div class="segmented"><For each={["Recent", "Slowest", "Errors", "Stopped"]}>{m =>
          <button classList={{ active: mode() === m }} onClick={() => setMode(m)}>{m}</button>
        }</For></div>
        <span>{rows().length} runs | Change from previous success in this cell</span>
        <button onClick={props.close}>Close</button>
      </div>
      <div class="note-hits">
        <For each={rows()} fallback={<div>No matching runs with start and end times.</div>}>{run =>
          <button class="note-hit" onClick={() => props.select(run.id)}>
            <span>Cell {positions().get(run.id)}</span>
            {run.status} | {formatDuration(run.duration)}
            {changes().get(run)}
            {" | "}{run.finished}
          </button>
        }</For>
      </div>
    </section>
  );
}
