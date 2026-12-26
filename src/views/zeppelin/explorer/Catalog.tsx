import { createMemo, createSignal, For, Show } from "solid-js";
import { counted } from "../../../format";
import { catalogResults, catalogTables, quote } from "../../../zeppelin/catalog";
import FilterInput from "../../../components/FilterInput";
import Segmented from "../../../components/Segmented";
import PlanTree from "./PlanTree";

const TABLE_ACTIONS = ["Schema", "Partitions", "Preview", "Definition", "Plan"] as const;
type TableAction = (typeof TABLE_ACTIONS)[number];

/** What the user chose. The parent keeps it, because the catalog leaves the page when the user opens a different tab. */
export function createCatalogChoices() {
  const [catalog, setCatalog] = createSignal("");
  const [database, setDatabase] = createSignal("");
  const [table, setTable] = createSignal("");
  const [filter, setFilter] = createSignal("");
  const [action, setAction] = createSignal<TableAction>("Schema");
  return { catalog, setCatalog, database, setDatabase, table, setTable, filter, setFilter, action, setAction };
}

interface CatalogProps {
  choices: ReturnType<typeof createCatalogChoices>;
  /** Finds the saved answer of a query. */
  result: ReturnType<typeof catalogResults>;
  busy: boolean;
  run: (text: string) => void;
}

export default function Catalog(props: CatalogProps) {
  const { catalog, setCatalog, database, setDatabase, table, setTable, filter, setFilter, action, setAction } = props.choices;
  const catalogQuery = "SHOW CATALOGS";
  const dbQuery = () => "SHOW DATABASES" + (catalog() ? ` IN ${quote(catalog())}` : "");
  const namespace = () => [catalog(), database()].filter(Boolean).map(quote).join(".");
  const tableQuery = () => "SHOW TABLES" + (namespace() ? ` IN ${namespace()}` : "");
  const tables = createMemo(() => catalogTables(props.result(tableQuery()), namespace()));
  const visible = createMemo(() => tables().filter(t => t.label.toLowerCase().includes(filter().trim().toLowerCase())));
  const selected = () => visible().find(t => t.path === table());
  const query = () => {
    if (!selected()) return "";
    if (action() === "Preview") return `SELECT * FROM ${table()} LIMIT 20`;
    if (action() === "Definition") return `SHOW CREATE TABLE ${table()}`;
    if (action() === "Plan") return `EXPLAIN FORMATTED SELECT * FROM ${table()} LIMIT 20`;
    if (action() === "Partitions") return `SHOW PARTITIONS ${table()}`;
    return `DESCRIBE TABLE ${table()}`;
  };
  function resetTable() {
    setTable("");
    setFilter("");
    setAction("Schema");
  }
  function load(label: string, sql: () => string) {
    return <button disabled={props.busy}
      title={props.busy ? "Wait for the current run to finish" : `Add and run %spark.sql\n${sql()}`}
      onClick={() => props.run(`%spark.sql\n${sql()}`)}>{label}</button>;
  }
  return (
    <>
      <div class="note-nav-controls">
        {load("Load catalogs", () => catalogQuery)}
        <select aria-label="Catalog" value={catalog()} onChange={e => { setCatalog(e.currentTarget.value); setDatabase(""); resetTable(); }}>
          <option value="">Current catalog</option>
          <For each={props.result(catalogQuery)?.rows}>{row => <option value={row[0]} selected={row[0] === catalog()}>{row[0]}</option>}</For>
        </select>
        {load("Load databases", dbQuery)}
        <select aria-label="Database" value={database()} onChange={e => { setDatabase(e.currentTarget.value); resetTable(); }}>
          <option value="">{catalog() ? "Choose a database" : "Current database"}</option>
          <For each={props.result(dbQuery())?.rows}>{row => <option value={row[0]} selected={row[0] === database()}>{row[0]}</option>}</For>
        </select>
        <Show when={!catalog() || database()}>{load("Load tables", tableQuery)}</Show>
        <FilterInput placeholder="Filter tables" value={filter()} onChange={setFilter} />
      </div>
      <Show when={props.result(tableQuery())}>
        <div class="note-nav-controls">
          <select aria-label="Table" value={table()} onChange={e => setTable(e.currentTarget.value)}>
            <option value="">{counted(visible().length, "table")}</option>
            <For each={visible()}>{t => <option value={t.path} selected={t.path === table()}>{t.label}</option>}</For>
          </select>
          <Show when={selected()}>
            <Segmented label="Query" choices={TABLE_ACTIONS} value={action()} onPick={setAction} />
            <code>{query()}</code>
            <button disabled={props.busy} onClick={() => props.run(`%spark.sql\n${query()}`)}>Add and run</button>
          </Show>
        </div>
        <Show when={props.result(query())}>{data =>
          <Show when={action() !== "Plan" && data().headers.length > 1} fallback={
            <div class="spark-summary">
              <Show when={action() === "Plan"} fallback={<For each={data().rows}>{row => <div>{row.join("\t")}</div>}</For>}>
                <PlanTree text={data().rows.map(row => row.join(" ")).join("\n")} />
              </Show>
            </div>
          }>
            <div class="table-wrap"><table class="data">
              <thead><tr><For each={data().headers}>{header => <th>{header}</th>}</For></tr></thead>
              <tbody><For each={data().rows}>{row => <tr><For each={row}>{value => <td title={value}>{value}</td>}</For></tr>}</For></tbody>
            </table></div>
          </Show>
        }</Show>
      </Show>
    </>
  );
}
