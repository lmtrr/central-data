import { createMemo, createSignal, For, Show } from "solid-js";
import { formatTime } from "../../../format";
import { quote } from "../../../zeppelin/catalog";
import type { SparkWorkspace } from "../../../zeppelin/workspace";
import FilterInput from "../../../components/FilterInput";

interface Props {
  workspace: SparkWorkspace;
  busy: boolean;
  run: (text: string) => void;
}

export default function WorkspaceTables(props: Props) {
  const [filter, setFilter] = createSignal("");
  const groups = createMemo(() => {
    const search = filter().trim().toLowerCase();
    const tables = props.workspace.tables();
    const grouped = new Map<string, typeof tables>();
    for (const t of tables) {
      if (!t.path.toLowerCase().includes(search) && !t.fields.some(f => f.name.toLowerCase().includes(search))) continue;
      const db = t.path.slice(0, t.path.lastIndexOf("."));
      if (!grouped.has(db)) grouped.set(db, []);
      grouped.get(db)!.push(t);
    }
    return [...grouped];
  });
  return <>
    <div class="note-nav-controls">
      <FilterInput placeholder="Find tables or columns" value={filter()} onChange={setFilter} />
      <button disabled={!props.workspace.tables().length} onClick={props.workspace.save}>Save metadata</button>
      <Show when={props.workspace.savedAt()}>{at => <>
        <span>Local copy: {formatTime(at())}</span>
        <button onClick={props.workspace.clear}>Clear local copy</button>
      </>}</Show>
    </div>
    <div class="workspace-tree">
      <small>Save stores names, types and partition keys on this device without encryption. Saved metadata can be out of date.</small>
      <For each={groups()} fallback={<p>{props.workspace.invalid() ? "Connection changed. Reopen this notebook." :
        filter() ? "No matches." : "Run SHOW TABLES or DESCRIBE TABLE db.table in a Spark SQL cell to see tables here."}</p>}>
        {([db, tables]) => <details open={!!filter()}>
          <summary>{db} ({tables.length})</summary>
          <For each={tables}>{table => {
            const path = table.path.split(".").map(quote).join(".");
            const sql = `DESCRIBE TABLE ${path}`;
            return <details open={!!filter()}>
              <summary>{table.path.slice(db.length + 1)}</summary>
              <For each={table.fields}>{field =>
                <div><code>{field.name}</code> {field.type} {field.partition && <strong>Partition key</strong>}</div>
              }</For>
              <div><code>{sql}</code> <button disabled={props.busy} onClick={() => props.run(`%spark.sql\n${sql}`)}>Add and run</button></div>
            </details>;
          }}</For>
        </details>}
      </For>
    </div>
  </>;
}
