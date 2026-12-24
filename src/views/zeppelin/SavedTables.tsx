import { counted } from "../../format";
import { invoke } from "@tauri-apps/api/core";
import { createMemo, createSignal, For, onCleanup, Show, type JSX } from "solid-js";
import ChevronFirst from "lucide-solid/icons/chevron-first";
import ChevronLast from "lucide-solid/icons/chevron-last";
import ChevronLeft from "lucide-solid/icons/chevron-left";
import ChevronRight from "lucide-solid/icons/chevron-right";
import FilterInput from "../../components/FilterInput";
import PanelHeader from "../../components/PanelHeader";
import { connExtras } from "../../connections/params";
import type { Connection } from "../../connections/types";
import { isNumber } from "../../sortOrder";
import { reportError } from "../../status";
import { parseTsv } from "../../zeppelin/helpers";
import type { ZeppelinNoteInfo } from "../../zeppelin/types";

type Table = { id: number; cell: number; headers: string[]; pages: number; total: number; matches?: number };
const ALL_COLUMNS = -1;
const ORIGINAL_ORDER = -1;
type Sort = { column: number; mode: "text" | "numeric" | "date"; descending: boolean };
const NO_SORT: Sort = { column: ORIGINAL_ORDER, mode: "text", descending: false };

function SortFields(props: {
  headers: string[]; busy: boolean; sort: Sort; change: (sort: Sort) => void; primaryColumn?: number;
}) {
  const secondary = props.primaryColumn !== undefined;
  return <>
    <select aria-label={secondary ? "Secondary sort column" : "Sort column"} disabled={props.busy}
      value={props.sort.column} onChange={e => props.change({ ...props.sort, column: Number(e.currentTarget.value) })}>
      <option value={ORIGINAL_ORDER}>{secondary ? "No secondary sort" : "Original order"}</option>
      <For each={props.headers}>{(name, i) =>
        <option disabled={i() === props.primaryColumn} value={i()}>{secondary ? "Then" : "Sort"}: {name}</option>
      }</For>
    </select>
    <Show when={props.sort.column !== ORIGINAL_ORDER}>
      <select aria-label={secondary ? "Secondary sort type" : "Sort type"} disabled={props.busy}
        value={props.sort.mode} onChange={e => props.change({ ...props.sort, mode: e.currentTarget.value as Sort["mode"] })}>
        <option value="text">Text</option>
        <option value="numeric">Exact number</option>
        <option value="date">Date or timestamp</option>
      </select>
      <label><input type="checkbox" disabled={props.busy} checked={props.sort.descending}
        onChange={e => props.change({ ...props.sort, descending: e.currentTarget.checked })} />
        {secondary ? "Secondary descending" : "Descending"}</label>
    </Show>
  </>;
}

function PageButton(props: { label: string; disabled: boolean; go: () => void; children: JSX.Element }) {
  return <button class="icon-btn" title={props.label} aria-label={props.label} disabled={props.disabled}
    onClick={() => props.go()}>{props.children}</button>;
}

export default function SavedTables(props: { conn: Connection; note: ZeppelinNoteInfo; close: () => void }) {
  const [tables, setTables] = createSignal<Table[]>([]);
  const [current, setCurrent] = createSignal<Table>();
  const [rows, setRows] = createSignal<string[][]>([]);
  const [page, setPage] = createSignal(0);
  const [busy, setBusy] = createSignal(true);
  const [filter, setFilter] = createSignal("");
  let appliedFilter = "";
  const [filterColumn, setFilterColumn] = createSignal(ALL_COLUMNS);
  const [primary, setPrimary] = createSignal(NO_SORT);
  const [secondary, setSecondary] = createSignal(NO_SORT);
  const numeric = createMemo(() => (current()?.headers ?? []).map((_, i) => {
    const values = rows().map(row => row[i]).filter(Boolean);
    return values.length > 0 && values.every(isNumber);
  }));
  const sorted = () => primary().column !== ORIGINAL_ORDER;
  const activeMode = (mode: Sort["mode"]) => sorted() && (primary().mode === mode ||
    (secondary().column !== ORIGINAL_ORDER && secondary().mode === mode));

  let closed = false;
  let clearedWhileBusy = false;
  /** Runs one piece of work at a time. Only this function changes `busy`. */
  async function run(work: () => Promise<void>): Promise<void> {
    clearedWhileBusy = false;
    setBusy(true);
    try {
      await work();
    } catch (error) { if (!closed) reportError(error); }
    if (closed) return;
    const table = current();
    if (table && clearedWhileBusy && appliedFilter) return query(table);
    setBusy(false);
  }

  const exportCsv = (table: Table) => run(async () => {
    await invoke("export_saved_csv", { id: table.id, headers: table.headers });
  });

  function query(table: Table, reset = false) {
    if (reset) {
      setFilter("");
      setFilterColumn(ALL_COLUMNS);
      setPrimary(NO_SORT);
      setSecondary(NO_SORT);
    }
    return run(() => readQuery(table));
  }
  async function readQuery(table: Table) {
    const sentFilter = filter();
    const result = await invoke<{ pages: number; matches: number }>("query_result", {
      id: table.id, filter: sentFilter, column: sorted() ? primary().column : null,
      descending: primary().descending, options: {
        mode: primary().mode,
        secondary: sorted() && secondary().column !== ORIGINAL_ORDER ? secondary() : null,
        filterColumn: filterColumn() === ALL_COLUMNS ? null : filterColumn(),
      },
    });
    if (closed) return;
    appliedFilter = sentFilter;
    if (!result.pages) {
      setCurrent({ ...table, ...result });
      setRows([]);
      setPage(0);
      return;
    }
    await readPage({ ...table, ...result }, 0);
  }
  function changeFilter(table: Table, value: string) {
    setFilter(value);
    if (busy()) {
      clearedWhileBusy = !value;
      return;
    }
    if (!value && appliedFilter) void query(table);
  }
  function release(items: Table[]) {
    for (const { id } of items) void invoke("close_result", { id }).catch(reportError);
  }
  function dispose() {
    if (closed) return;
    closed = true;
    release(tables());
  }
  onCleanup(dispose);
  const load = (table: Table, next: number) => run(() => readPage(table, next));
  async function readPage(table: Table, next: number) {
    try {
      const data = await invoke<string>("result_page", { id: table.id, page: next });
      if (closed) return;
      setRows(parseTsv("header\n" + data).rows);
      setCurrent(table);
      setPage(next);
    } catch (error) {
      if (closed) return;
      reportError(error);
      dispose();
      props.close();
    }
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
    <PanelHeader title="Saved tables" close={() => { dispose(); props.close(); }}>
      <span class="panel-note">{props.note.name}</span>
    </PanelHeader>
    <div class="note-nav-controls">
      <Show when={current()} fallback={busy() ? "Reading tables…" : "No saved table rows."}>{table => <>
        <select aria-label="Saved table" disabled={busy()} value={table().id}
          onChange={e => void query(tables()[e.currentTarget.selectedIndex], true)}>
          <For each={tables()}>{(item, i) => <option value={item.id}>Cell {item.cell}, table {i() + 1}</option>}</For>
        </select>
        <span>{(table().matches ?? table().total).toLocaleString()} of {counted(table().total, "row")}</span>
        <div class="pager">
          <PageButton label="First page" disabled={busy() || !page()} go={() => void load(table(), 0)}><ChevronFirst /></PageButton>
          <PageButton label="Previous page" disabled={busy() || !page()} go={() => void load(table(), page() - 1)}><ChevronLeft /></PageButton>
          <Show when={table().pages} fallback="No matches">
            <label>Page <input class="result-page" aria-label="Saved result page" type="number" min="1" max={table().pages}
              value={page() + 1} disabled={busy()} onChange={e => {
                const next = e.currentTarget.valueAsNumber - 1;
                e.currentTarget.value = String(page() + 1);
                if (Number.isInteger(next) && next >= 0 && next < table().pages && next !== page()) void load(table(), next);
              }} /> of {table().pages.toLocaleString()}</label>
          </Show>
          <PageButton label="Next page" disabled={busy() || page() + 1 >= table().pages} go={() => void load(table(), page() + 1)}><ChevronRight /></PageButton>
          <PageButton label="Last page" disabled={busy() || page() + 1 >= table().pages} go={() => void load(table(), table().pages - 1)}><ChevronLast /></PageButton>
        </div>
        <button class="export-csv" disabled={busy() || !table().pages} onClick={() => void exportCsv(table())}
          title="Export all pages with the applied filter and sort order">Export CSV</button>
      </>}</Show>
    </div>
    <Show when={current()}>{table => <form class="note-nav-controls" onSubmit={e => {
      e.preventDefault();
      if (!busy()) void query(table());
    }}>
      <FilterInput placeholder="Filter all pages" value={filter()} onChange={value => changeFilter(table(), value)} />
      <select aria-label="Filter column" disabled={busy()} value={filterColumn()} onChange={e => setFilterColumn(Number(e.currentTarget.value))}>
        <option value={ALL_COLUMNS}>All columns</option>
        <For each={table().headers}>{(name, i) => <option value={i()}>{name}</option>}</For>
      </select>
      <SortFields headers={table().headers} busy={busy()} sort={primary()} change={sort => {
        setPrimary(sort);
        if (!sorted() || sort.column === secondary().column) setSecondary(NO_SORT);
      }} />
      <Show when={sorted() && table().headers.length > 1}>
        <SortFields headers={table().headers} busy={busy()} sort={secondary()} change={setSecondary}
          primaryColumn={primary().column} />
      </Show>
      <Show when={activeMode("date")}>
        <small>Use YYYY-MM-DD or an ISO timestamp. Times without an offset use UTC.</small>
      </Show>
      <Show when={activeMode("numeric") || activeMode("date")}>
        <small>Blank and invalid values sort last.</small>
      </Show>
      <button disabled={busy()}>Apply</button>
      <button type="button" disabled={busy()} onClick={() => void query(table(), true)}>Reset</button>
    </form>}</Show>
    <Show when={current()}>{table => <div class="table-wrap"><table class="data">
      <thead><tr><For each={table().headers}>{(h, i) => <th classList={{ num: numeric()[i()] }}>{h}</th>}</For></tr></thead>
      <tbody><For each={rows()}>{row => <tr><For each={row}>{(value, i) => <td classList={{ num: numeric()[i()] }}>{value}</td>}</For></tr>}</For></tbody>
    </table></div>}</Show>
  </section>;
}
