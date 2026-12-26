import { createMemo, createSignal, For, Show } from "solid-js";
import type { SparkWorkspace } from "../../../zeppelin/workspace";

export default function CompareSchemas(props: { workspace: SparkWorkspace }) {
  const schemas = createMemo(() => props.workspace.tables().filter(t => t.fields.length));
  const [base, setBase] = createSignal("");
  const [target, setTarget] = createSignal("");
  const changes = createMemo(() => {
    const left = schemas().find(t => t.path === base());
    const right = schemas().find(t => t.path === target());
    if (!left || !right || left === right) return;
    const fields = (table: typeof left) => new Map(table.fields.map(f =>
      [f.name, f.type + (f.partition ? " (partition)" : "")]));
    const before = fields(left);
    const after = fields(right);
    const rows: string[] = [];
    for (const [name, type] of before) {
      if (!after.has(name)) rows.push(`Removed ${name}: ${type}`);
      else if (type !== after.get(name)) rows.push(`Changed ${name}: ${type} to ${after.get(name)}`);
    }
    for (const [name, type] of after) if (!before.has(name)) rows.push(`Added ${name}: ${type}`);
    return rows;
  });
  return <>
    <div class="note-nav-controls">
      <For each={["Base schema", "Target schema"]}>{label =>
        <select aria-label={label} value={label === "Base schema" ? base() : target()}
          onChange={e => (label === "Base schema" ? setBase : setTarget)(e.currentTarget.value)}>
          <option value="">{label}</option>
          <For each={schemas()}>{t =>
            <option value={t.path} selected={t.path === (label === "Base schema" ? base() : target())}>{t.path}</option>
          }</For>
        </select>
      }</For>
    </div>
    <div class="workspace-tree">
      <Show when={changes()} fallback="Choose two different tables with DESCRIBE results.">
        {rows => <For each={rows()} fallback="Column names, types and partition flags match.">{row => <div>{row}</div>}</For>}
      </Show>
    </div>
  </>;
}
