import { createMemo, createSignal, For, Show } from "solid-js";
import { diffLines } from "diff";
import { copyOrReport } from "../../clipboard";
import { counted, formatDuration, formatTime } from "../../format";
import { catalogResults, catalogTables, planChecks, quote } from "../../zeppelin/catalog";
import { parseTsv } from "../../zeppelin/helpers";
import { interpreterResolver, type InterpreterResolver, type ResultInterpreter } from "../../zeppelin/interpreters";
import type { ZeppelinNote } from "../../zeppelin/types";
import type { SparkWorkspace } from "../../zeppelin/workspace";
import FrameInspector from "./FrameInspector";
import FilterInput from "../../components/FilterInput";
import PanelHeader from "../../components/PanelHeader";
import Segmented from "../../components/Segmented";
import ServerTime from "./ServerTime";

interface Props {
  server?: string;
  note: ZeppelinNote;
  workspace?: SparkWorkspace;
  resolve?: InterpreterResolver;
  busy: boolean;
  run: (text: string) => void;
  close: () => void;
}

function PlanTree(props: { text: string }) {
  const nodes = createMemo(() => {
    const lines = props.text.split("\n");
    const details = lines.findIndex(line => /^\s*\(\d+\)\s/.test(line));
    return lines.slice(0, details < 0 ? lines.length : details).flatMap(line => {
      const match = /^([ :|+-]*)(?:\*\s*)?([A-Za-z].*)$/.exec(line);
      return match ? [{ depth: Math.floor(match[1].length / 3), label: match[2] }] : [];
    });
  });
  return <>
    <For each={planChecks(props.text)}>{check => <div>{check}</div>}</For>
    <ol class="plan-tree" aria-label="Physical plan"><For each={nodes()}>{node =>
      <li style={{ "margin-left": `${node.depth * 18}px` }}><code>{node.label}</code></li>
    }</For></ol>
    <details><summary>Full plan</summary><pre>{props.text}</pre></details>
  </>;
}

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

function Plans(props: { workspace: SparkWorkspace; note: ZeppelinNote }) {
  const [base, setBase] = createSignal("");
  const [target, setTarget] = createSignal("");
  const plans = createMemo(() => {
    const results = new Map<string, { label: string; text: string }>();
    if (props.workspace.invalid()) return results;
    const positions = new Map(props.note.paragraphs.map((cell, i) => [cell.id, i + 1]));
    for (const cell of props.workspace.verified()) {
      if (cell.results?.code === "ERROR" || props.workspace.interpreter(cell) !== "spark.sql") continue;
      const sql = (cell.text ?? "").replace(/^\s*%[\w.-]+\s+/, "").trim();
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

function Compare(props: { workspace: SparkWorkspace }) {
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

function Queries(props: { workspace: SparkWorkspace; server?: string }) {
  const [filter, setFilter] = createSignal("");
  const changes = createMemo(() => {
    const last = new Map<string, number>();
    const labels = new Map<string, string>();
    for (const query of [...props.workspace.queries()].reverse()) {
      if (query.duration == null) continue;
      const previous = last.get(query.sql);
      const delta = previous ? Math.round((query.duration / previous - 1) * 100) : undefined;
      labels.set(query.id, formatDuration(query.duration) + (delta == null ? "" : ` (${delta > 0 ? "+" : ""}${delta}% vs previous identical SQL)`));
      last.set(query.sql, query.duration);
    }
    return labels;
  });
  const matches = createMemo(() => props.workspace.queries().filter(q => q.sql.toLowerCase().includes(filter().toLowerCase())));
  return <>
    <div class="note-nav-controls">
      <FilterInput placeholder="Find SQL" label="Filter query history" value={filter()} onChange={setFilter} />
      Successful Spark SQL runs in this tab
    </div>
    <div class="workspace-tree">
      <For each={matches()} fallback="No matching runs.">{q =>
        <details>
          <summary>
            <ServerTime class="query-time" server={props.server} clock={q.finished} />
            <span class="query-duration">{changes().get(q.id)}</span>
            <span class="query-sql">{q.sql.trim().slice(0, 80)}</span>
          </summary>
          <pre>{q.sql}</pre>
          <button onClick={() => copyOrReport(q.sql)}>Copy SQL</button>
        </details>
      }</For>
    </div>
  </>;
}

function Workspace(props: Props & { workspace: SparkWorkspace }) {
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

const NOTE_TABS = ["Catalog", "DataFrame"] as const;
const WORKSPACE_TABS = ["Catalog", "Workspace", "Compare", "Queries", "Plans", "DataFrame"] as const;
type ExplorerTab = (typeof WORKSPACE_TABS)[number];
const TABLE_ACTIONS = ["Schema", "Partitions", "Preview", "Definition", "Plan"] as const;
type TableAction = (typeof TABLE_ACTIONS)[number];

export default function DataExplorer(props: Props) {
  const [tab, setTab] = createSignal<ExplorerTab>("Catalog");
  const [catalog, setCatalog] = createSignal("");
  const [database, setDatabase] = createSignal("");
  const [table, setTable] = createSignal("");
  const [filter, setFilter] = createSignal("");
  const [action, setAction] = createSignal<TableAction>("Schema");
  const finished = createMemo(() => props.note.paragraphs.filter(p => p.status === "FINISHED"), [], {
    equals: (a, b) => a.length === b.length && a.every((p, i) => p.text === b[i].text && p.results === b[i].results),
  });
  const defaultGroup = createMemo(() => props.note.defaultInterpreterGroup);
  const resolve = createMemo(() => props.resolve ?? interpreterResolver(defaultGroup(), null));
  const interpreter: ResultInterpreter = cell => props.workspace?.interpreter(cell) ?? resolve()(cell.text);
  const result = createMemo(() => catalogResults(props.workspace?.verified() ?? finished(), interpreter));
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
    <section class="note-nav data-explorer" aria-label="Data explorer">
      <PanelHeader title="Data explorer" close={props.close}>
        <Segmented label="Source" choices={props.workspace ? WORKSPACE_TABS : NOTE_TABS} value={tab()} onPick={setTab} />
        <span class="panel-note">Queries add and run a new Spark cell.</span>
      </PanelHeader>
      <Show when={tab() === "Compare" && props.workspace}>{workspace => <Compare workspace={workspace()} />}</Show>
      <Show when={tab() === "Queries" && props.workspace}>{workspace => <Queries workspace={workspace()} server={props.server} />}</Show>
      <Show when={tab() === "Plans" && props.workspace}>{workspace => <Plans workspace={workspace()} note={props.note} />}</Show>
      <Show when={tab() === "Workspace" && props.workspace}>{workspace =>
        <Workspace {...props} workspace={workspace()} />
      }</Show>
      <Show when={tab() === "DataFrame"}>
        <FrameInspector cells={finished()} interpreter={interpreter} busy={props.busy} run={props.run} />
      </Show>
      <Show when={tab() === "Catalog"}>
      <div class="note-nav-controls">
        {load("Load catalogs", () => catalogQuery)}
        <select aria-label="Catalog" value={catalog()} onChange={e => { setCatalog(e.currentTarget.value); setDatabase(""); resetTable(); }}>
          <option value="">Current catalog</option>
          <For each={result()(catalogQuery)?.rows}>{row => <option value={row[0]} selected={row[0] === catalog()}>{row[0]}</option>}</For>
        </select>
        {load("Load databases", dbQuery)}
        <select aria-label="Database" value={database()} onChange={e => { setDatabase(e.currentTarget.value); resetTable(); }}>
          <option value="">{catalog() ? "Choose a database" : "Current database"}</option>
          <For each={result()(dbQuery())?.rows}>{row => <option value={row[0]} selected={row[0] === database()}>{row[0]}</option>}</For>
        </select>
        <Show when={!catalog() || database()}>{load("Load tables", tableQuery)}</Show>
        <FilterInput placeholder="Filter tables" value={filter()} onChange={setFilter} />
      </div>
      <Show when={result()(tableQuery())}>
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
        <Show when={result()(query())}>{data =>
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
      </Show>
    </section>
  );
}
