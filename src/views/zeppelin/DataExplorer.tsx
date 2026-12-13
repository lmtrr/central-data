import { createMemo, createSignal, For, Show } from "solid-js";
import { catalogResults, catalogTables, quote } from "../../zeppelin/catalog";
import type { ZeppelinNote } from "../../zeppelin/types";
import FrameInspector from "./FrameInspector";

interface Props {
  note: ZeppelinNote;
  busy: boolean;
  run: (text: string) => void;
  close: () => void;
}

export default function DataExplorer(props: Props) {
  const [frames, setFrames] = createSignal(false);
  const [catalog, setCatalog] = createSignal("");
  const [database, setDatabase] = createSignal("");
  const [table, setTable] = createSignal("");
  const [filter, setFilter] = createSignal("");
  const [action, setAction] = createSignal("Schema");
  const finished = createMemo(() => props.note.paragraphs.filter(p => p.status === "FINISHED"), [], {
    equals: (a, b) => a.length === b.length && a.every((p, i) => p.text === b[i].text && p.results === b[i].results),
  });
  const interpreter = createMemo(() => props.note.defaultInterpreterGroup);
  const result = createMemo(() => catalogResults(finished(), interpreter()));
  const catalogQuery = "SHOW CATALOGS";
  const dbQuery = () => "SHOW DATABASES" + (catalog() ? ` IN ${quote(catalog())}` : "");
  const namespace = () => [catalog(), database()].filter(Boolean).map(quote).join(".");
  const tableQuery = () => "SHOW TABLES" + (namespace() ? ` IN ${namespace()}` : "");
  const tables = createMemo(() => catalogTables(result()(tableQuery()), namespace()));
  const visible = createMemo(() => tables().filter(t => t.label.toLowerCase().includes(filter().trim().toLowerCase())));
  const selected = () => visible().find(t => t.path === table());
  const query = () => {
    if (!selected()) return "";
    if (action() === "Preview") return `SELECT * FROM ${table()} LIMIT 20`;
    if (action() === "Partitions") return `SHOW PARTITIONS ${table()}`;
    return `DESCRIBE TABLE ${table()}`;
  };
  function resetTable() {
    setTable("");
    setFilter("");
    setAction("Schema");
  }
  function load(sql: () => string) {
    return <button disabled={props.busy} title={`Add and run %spark.sql\n${sql()}`}
      onClick={() => props.run(`%spark.sql\n${sql()}`)}>{sql()}</button>;
  }
  return (
    <section class="note-nav data-explorer" aria-label="Data explorer">
      <div class="note-nav-controls">
        <strong>Data explorer</strong>
        <div class="segmented">
          <button classList={{ active: !frames() }} onClick={() => setFrames(false)}>Catalog</button>
          <button classList={{ active: frames() }} onClick={() => setFrames(true)}>DataFrame</button>
        </div>
        <span>Queries add and run a new Spark cell.</span>
        <button onClick={props.close}>Close</button>
      </div>
      <Show when={frames()}>
        <FrameInspector cells={finished()} interpreter={interpreter()} busy={props.busy} run={props.run} />
      </Show>
      <Show when={!frames()}>
      <div class="note-nav-controls">
        {load(() => catalogQuery)}
        <select aria-label="Catalog" value={catalog()} onChange={e => { setCatalog(e.currentTarget.value); setDatabase(""); resetTable(); }}>
          <option value="">Current catalog</option>
          <For each={result()(catalogQuery)?.rows}>{row => <option value={row[0]}>{row[0]}</option>}</For>
        </select>
        {load(dbQuery)}
        <select aria-label="Database" value={database()} onChange={e => { setDatabase(e.currentTarget.value); resetTable(); }}>
          <option value="">{catalog() ? "Choose a database" : "Current database"}</option>
          <For each={result()(dbQuery())?.rows}>{row => <option value={row[0]}>{row[0]}</option>}</For>
        </select>
        <Show when={!catalog() || database()}>{load(tableQuery)}</Show>
        <input type="search" aria-label="Filter tables" placeholder="Filter tables" value={filter()} onInput={e => setFilter(e.currentTarget.value)} />
      </div>
      <Show when={result()(tableQuery())}>
        <div class="note-nav-controls">
          <select aria-label="Table" value={table()} onChange={e => setTable(e.currentTarget.value)}>
            <option value="">{visible().length} tables</option>
            <For each={visible()}>{t => <option value={t.path}>{t.label}</option>}</For>
          </select>
          <Show when={selected()}>
            <div class="segmented"><For each={["Schema", "Partitions", "Preview"]}>{mode =>
              <button classList={{ active: action() === mode }} onClick={() => setAction(mode)}>{mode}</button>
            }</For></div>
            <code>{query()}</code>
            <button disabled={props.busy} onClick={() => props.run(`%spark.sql\n${query()}`)}>Add and run</button>
          </Show>
        </div>
        <Show when={result()(query())}>{data =>
          <div class="spark-summary"><For each={data().rows}>{row => <div>{row.join(" | ")}</div>}</For></div>
        }</Show>
      </Show>
      </Show>
    </section>
  );
}
