import { invoke } from "@tauri-apps/api/core";
import { createSignal, For, onCleanup, Show } from "solid-js";
import { connExtras } from "../../connections/params";
import type { Connection } from "../../connections/types";
import { reportError } from "../../status";
import { parseTsv } from "../../zeppelin/helpers";
import type { ZeppelinNoteInfo } from "../../zeppelin/types";

type Table = { id: number; cell: number; headers: string[]; pages: number };

export default function SavedTables(props: { conn: Connection; note: ZeppelinNoteInfo; close: () => void }) {
  const [tables, setTables] = createSignal<Table[]>([]);
  const [current, setCurrent] = createSignal<Table>();
  const [rows, setRows] = createSignal<string[][]>([]);
  const [page, setPage] = createSignal(0);
  const [busy, setBusy] = createSignal(true);
  let closed = false;
  function release(items: Table[]) {
    for (const { id } of items) void invoke("close_result", { id }).catch(reportError);
  }
  onCleanup(() => { closed = true; release(tables()); });
  async function load(table: Table, next: number) {
    setBusy(true);
    try {
      const data = await invoke<string>("result_page", { id: table.id, page: next });
      if (closed) return;
      setRows(parseTsv("header\n" + data).rows);
      setCurrent(table);
      setPage(next);
    } catch (error) {
      if (!closed) { reportError(error); props.close(); }
    } finally { setBusy(false); }
  }
  void invoke<Table[]>("inspect_tables", { connectionId: props.conn.id,
    params: { url: props.conn.url, ...connExtras(props.conn), noteId: props.note.id },
  }).then(items => {
    if (closed) return release(items);
    setTables(items);
    if (items.length) void load(items[0], 0);
    else setBusy(false);
  }).catch(error => { if (!closed) { reportError(error); props.close(); } });
  return <section class="note-nav result-table">
    <div class="note-nav-controls">
      <strong>{props.note.name} | Saved tables</strong>
      <Show when={current()} fallback={busy() ? "Reading tables..." : "No saved table rows."}>{table => <>
        <select aria-label="Saved table" disabled={busy()} value={table().id}
          onChange={e => void load(tables()[e.currentTarget.selectedIndex], 0)}>
          <For each={tables()}>{(item, i) => <option value={item.id}>Cell {item.cell} | Table {i() + 1}</option>}</For>
        </select>
        <button disabled={busy() || !page()} onClick={() => void load(table(), page() - 1)}>Previous</button>
        Page {page() + 1} / {table().pages}
        <button disabled={busy() || page() + 1 >= table().pages} onClick={() => void load(table(), page() + 1)}>Next</button>
      </>}</Show>
      <button onClick={props.close}>Close tables</button>
    </div>
    <Show when={current()}>{table => <div class="table-wrap"><table class="data">
      <thead><tr><For each={table().headers}>{h => <th>{h}</th>}</For></tr></thead>
      <tbody><For each={rows()}>{row => <tr><For each={row}>{value => <td>{value}</td>}</For></tr>}</For></tbody>
    </table></div>}</Show>
  </section>;
}
