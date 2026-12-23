import { createMemo, createSignal, For, Show } from "solid-js";
import SearchIcon from "lucide-solid/icons/search";
import { formatTime } from "../format";
import { state } from "../store";
import { shareSnapshot, snapshots } from "../zeppelin/workspace";

export default function DatabaseWindow() {
  const [filter, setFilter] = createSignal("");
  const connections = createMemo(() => state.connections.filter(c => c.type === "zeppelin" && c.enabled !== false));
  return <section class="database-window" aria-label="Databases">
    <div class="explorer-header"><span class="explorer-title">Databases</span></div>
    <div class="explorer-filter"><SearchIcon size={14} class="explorer-filter-icon" /><input type="search" placeholder="Find tables or columns" aria-label="Find saved schemas"
      onInput={e => setFilter(e.currentTarget.value.trim().toLowerCase())} /></div>
    <div class="workspace-tree">
    <p>Share a snapshot to use it in Spark SQL cells on this connection. Saving it again stops sharing.</p>
    <For each={connections()} fallback="No enabled Zeppelin connections.">{connection => {
      const saved = createMemo(() => snapshots(connection.id));
      return <details open>
        <summary>{connection.name}</summary>
        <For each={saved()} fallback={<p>Use Data explorer &gt; Workspace &gt; Save metadata in a notebook.</p>}>{snapshot =>
          <details open={!!filter()}>
            <summary>Note {snapshot.note} · {formatTime(snapshot.saved)}</summary>
            <label><input type="checkbox" checked={snapshot.shared === true}
              onChange={e => shareSnapshot(connection.id, snapshot.note, e.currentTarget.checked)} /> Share for completion</label>
            <For each={snapshot.tables.filter(t => t.path.toLowerCase().includes(filter()) ||
              t.fields.some(f => f.name.toLowerCase().includes(filter())))} fallback={<p>No matches.</p>}>{table =>
              <details open={!!filter()}>
                <summary>{table.path}</summary>
                <Show when={table.fields.length} fallback="No saved columns.">
                  <For each={table.fields}>{field =>
                    <div><code>{field.name}</code> {field.type} {field.partition && <strong>Partition key</strong>}</div>
                  }</For>
                </Show>
              </details>
            }</For>
          </details>
        }</For>
      </details>;
    }}</For>
    </div>
  </section>;
}
