import { invoke } from "@tauri-apps/api/core";
import { createSignal, For, onCleanup, Show } from "solid-js";
import { connExtras } from "../../connections/params";
import type { Connection } from "../../connections/types";
import { reportError } from "../../status";
import { parseTsv } from "../../zeppelin/helpers";
import type { ZeppelinNoteInfo } from "../../zeppelin/types";

type Table = { id: number; cell: number; headers: string[]; pages: number; total: number; matches?: number };
const ALL_COLUMNS = -1;
const ORIGINAL_ORDER = -1;

export default function SavedTables(props: { conn: Connection; note: ZeppelinNoteInfo; close: () => void }) {
  const [tables, setTables] = createSignal<Table[]>([]);
  const [current, setCurrent] = createSignal<Table>();
  const [rows, setRows] = createSignal<string[][]>([]);
  const [page, setPage] = createSignal(0);
  const [busy, setBusy] = createSignal(true);
  const [filter, setFilter] = createSignal("");
  const [filterColumn, setFilterColumn] = createSignal(ALL_COLUMNS);
  const [column, setColumn] = createSignal(ORIGINAL_ORDER);
  const [numeric, setNumeric] = createSignal(false);
  const [descending, setDescending] = createSignal(false);
  async function query(table: Table, reset = false) {
    if (reset) {
      setFilter("");
      setFilterColumn(ALL_COLUMNS);
      setColumn(ORIGINAL_ORDER);
      setNumeric(false);
      setDescending(false);
    }
    setBusy(true);
    try {
      const result = await invoke<{ pages: number; matches: number }>("query_result", {
        id: table.id, filter: filter(), column: column() === ORIGINAL_ORDER ? null : column(),
        descending: descending(), options: {
          numeric: numeric() && column() !== ORIGINAL_ORDER,
          filterColumn: filterColumn() === ALL_COLUMNS ? null : filterColumn(),
        },
      });
      if (closed) return;
      if (result.pages) return await load({ ...table, ...result }, 0);
      setCurrent({ ...table, ...result });
      setRows([]);
      setPage(0);
    } catch (error) { if (!closed) reportError(error); }
    finally { setBusy(false); }
  }
  let closed = false;
  function release(items: Table[]) {
    for (const { id } of items) void invoke("close_result", { id }).catch(reportError);
  }
  function dispose() {
    if (closed) return;
    closed = true;
    release(tables());
  }
  onCleanup(dispose);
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
          onChange={e => void query(tables()[e.currentTarget.selectedIndex], true)}>
          <For each={tables()}>{(item, i) => <option value={item.id}>Cell {item.cell} | Table {i() + 1}</option>}</For>
        </select>
        <span>{table().matches ?? table().total} of {table().total} rows</span>
        <button disabled={busy() || !page()} onClick={() => void load(table(), 0)}>First</button>
        <button disabled={busy() || !page()} onClick={() => void load(table(), page() - 1)}>Previous</button>
        <Show when={table().pages} fallback="No matches">
          <label>Page <input class="result-page" aria-label="Saved result page" type="number" min="1" max={table().pages}
            value={page() + 1} disabled={busy()} onChange={e => {
              const next = e.currentTarget.valueAsNumber - 1;
              e.currentTarget.value = String(page() + 1);
              if (Number.isInteger(next) && next >= 0 && next < table().pages && next !== page()) void load(table(), next);
            }} /> / {table().pages}</label>
        </Show>
        <button disabled={busy() || page() + 1 >= table().pages} onClick={() => void load(table(), page() + 1)}>Next</button>
        <button disabled={busy() || page() + 1 >= table().pages} onClick={() => void load(table(), table().pages - 1)}>Last</button>
      </>}</Show>
      <button onClick={() => { dispose(); props.close(); }}>Close tables</button>
    </div>
    <Show when={current()}>{table => <form class="note-nav-controls" onSubmit={e => {
      e.preventDefault();
      if (!busy()) void query(table());
    }}>
      <input aria-label="Filter all pages" placeholder="Filter all pages" disabled={busy()} value={filter()} onInput={e => setFilter(e.currentTarget.value)} />
      <select aria-label="Filter column" disabled={busy()} value={filterColumn()} onChange={e => setFilterColumn(Number(e.currentTarget.value))}>
        <option value={ALL_COLUMNS}>All columns</option>
        <For each={table().headers}>{(name, i) => <option value={i()}>{name}</option>}</For>
      </select>
      <select aria-label="Sort column" disabled={busy()} value={column()} onChange={e => setColumn(Number(e.currentTarget.value))}>
        <option value={ORIGINAL_ORDER}>Original order</option>
        <For each={table().headers}>{(name, i) => <option value={i()}>Sort: {name}</option>}</For>
      </select>
      <label><input type="checkbox" disabled={busy() || column() === ORIGINAL_ORDER} checked={numeric()} onChange={e => setNumeric(e.currentTarget.checked)} />Numeric sort</label>
      <Show when={numeric() && column() !== ORIGINAL_ORDER}>
        <small>64-bit floating point can round values. Blank and invalid numbers sort last.</small>
      </Show>
      <label><input type="checkbox" disabled={busy() || column() < 0} checked={descending()} onChange={e => setDescending(e.currentTarget.checked)} />Descending</label>
      <button disabled={busy()}>Apply</button>
      <button type="button" disabled={busy()} onClick={() => void query(table(), true)}>Reset</button>
    </form>}</Show>
    <Show when={current()}>{table => <div class="table-wrap"><table class="data">
      <thead><tr><For each={table().headers}>{h => <th>{h}</th>}</For></tr></thead>
      <tbody><For each={rows()}>{row => <tr><For each={row}>{value => <td>{value}</td>}</For></tr>}</For></tbody>
    </table></div>}</Show>
  </section>;
}
