import { createMemo, createSignal, For, Show } from "solid-js";
import { diffLines } from "diff";
import { codeOf } from "../../../zeppelin/directive";
import { planChecks } from "../../../zeppelin/catalog";
import { parseTsv } from "../../../zeppelin/tsv";
import type { ZeppelinNote } from "../../../zeppelin/types";
import type { SparkWorkspace } from "../../../zeppelin/workspace";
import PlanTree from "./PlanTree";

function PlanDiff(props: { base: string; target: string }) {
  const changes = createMemo(() => diffLines(`${props.base}\n`, `${props.target}\n`, { timeout: 100 }));
  const before = createMemo(() => planChecks(props.base));
  const after = createMemo(() => planChecks(props.target));
  return <Show when={props.base !== props.target} fallback="Plan text matches.">
    <For each={after().filter(check => !before().includes(check))}>{check => <div>New check: {check}</div>}</For>
    <For each={before().filter(check => !after().includes(check))}>{check => <div>Base only: {check}</div>}</For>
    <small>Base to target. Changes to plan text or IDs do not measure run time.</small>
    <Show when={changes()} fallback={<div>Plan comparison timed out.</div>}>{diff =>
      <pre aria-label="Plan changes"><For each={diff()}>{part =>
        part.added ? <ins>+ {part.value}</ins> : part.removed ? <del>- {part.value}</del> : part.value
      }</For></pre>
    }</Show>
  </Show>;
}

export default function Plans(props: { workspace: SparkWorkspace; note: ZeppelinNote }) {
  const [base, setBase] = createSignal("");
  const [target, setTarget] = createSignal("");
  const plans = createMemo(() => {
    const results = new Map<string, { label: string; text: string }>();
    if (props.workspace.invalid()) return results;
    const positions = new Map(props.note.paragraphs.map((cell, i) => [cell.id, i + 1]));
    for (const cell of props.workspace.verified()) {
      if (cell.results?.code === "ERROR" || props.workspace.interpreter(cell) !== "spark.sql") continue;
      const sql = codeOf(cell.text);
      if (!/^explain\s+formatted\s+/i.test(sql)) continue;
      const data = cell.results?.msg?.find(msg => msg.type === "TABLE")?.data;
      if (!data) continue;
      const { headers, rows } = parseTsv(data);
      const text = rows.map(row => row.join("\t")).join("\n");
      if (headers.length !== 1 || headers[0].toLowerCase() !== "plan" || !text.trim()) continue;
      results.set(cell.id, { label: `Cell ${positions.get(cell.id)}: ${sql.slice(0, 80)}`, text });
    }
    return results;
  });
  return <>
    <div class="note-nav-controls">
      <For each={["Base plan", "Target plan"]}>{label =>
        <select aria-label={label} value={label === "Base plan" ? base() : target()}
          onChange={e => (label === "Base plan" ? setBase : setTarget)(e.currentTarget.value)}>
          <option value="">{label}</option>
          <For each={[...plans().keys()]}>{id => <option value={id}>{plans().get(id)?.label}</option>}</For>
        </select>
      }</For>
      Choose a base plan to inspect it. Choose a second plan to compare.
    </div>
    <div class="spark-summary">
      <Show when={plans().size} fallback="No Spark SQL EXPLAIN FORMATTED plan tables in this note.">
        <Show when={plans().get(base())}>{left =>
          <Show when={base() !== target() && plans().get(target())} fallback={<PlanTree text={left().text} />}>{right =>
            <PlanDiff base={left().text} target={right().text} />
          }</Show>
        }</Show>
      </Show>
    </div>
  </>;
}
