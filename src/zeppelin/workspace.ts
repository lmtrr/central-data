import { sortByName } from "../sortOrder";
import { createMemo, createSignal, onCleanup } from "solid-js";
import { reportError } from "../status";
import { parseTsv } from "./tsv";
import { parseZeppelinDate } from "./serverDate";
import type { InterpreterResolver, ResultInterpreter } from "./interpreters";
import type { ZeppelinParagraph } from "./types";

type Field = { name: string; type: string; partition: boolean };
type Table = { path: string; fields: Field[] };
type Snapshot = { saved: number; tables: Table[]; shared?: boolean };
const MAX_BYTES = 512 * 1024;
const QUERY_LIMIT = 50;
const MAX_QUERY_LENGTH = 32768;
const identifier = /^[\w$]+$/;
const qualified = /^[\w$]+(?:\.[\w$]+){1,2}$/;
const PREFIX = "zeppelin.workspace.v1:";
const resets = new Map<string, Set<() => void>>();
const [revision, changed] = createSignal(0);

export function snapshots(connection: string) {
  revision();
  const prefix = `${PREFIX}note:${connection}:`;
  try {
    return Object.keys(localStorage).filter(k => k.startsWith(prefix)).flatMap(key => {
      const snapshot = read(key);
      return snapshot ? [{ ...snapshot, note: key.slice(prefix.length) }] : [];
    }).sort((a, b) => b.saved - a.saved);
  } catch { return []; }
}

export function shareSnapshot(connection: string, note: string, shared: boolean) {
  const key = `${PREFIX}note:${connection}:${note}`;
  const snapshot = read(key);
  if (!snapshot) return;
  try {
    localStorage.setItem(key, JSON.stringify({ ...snapshot, shared }));
    changed(n => n + 1);
  } catch { reportError("Could not update schema sharing."); }
}

export function forgetWorkspaces(connection: string) {
  const prefix = `${PREFIX}note:${connection}:`;
  for (const [key, handlers] of resets) if (key.startsWith(prefix)) handlers.forEach(reset => reset());
  if (typeof localStorage === "undefined") return;
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith(prefix)) localStorage.removeItem(key);
    changed(n => n + 1);
  } catch { reportError("Could not clear saved Spark metadata for this connection."); }
}

function time(value?: string | null) {
  return parseZeppelinDate(value) ?? (value ? Date.parse(value) || 0 : 0);
}

type DefaultGroup = string | null | undefined;
type Source = { text?: string | null; finished?: string | null; group: DefaultGroup };

function verifiedResults(cells: () => ZeppelinParagraph[], runGroup: () => DefaultGroup) {
  let previous = new Map<string, Source>();
  return createMemo(() => {
    const next = new Map<string, Source>();
    const valid = cells().filter(cell => {
      if (cell.status !== "FINISHED") return false;
      const before = previous.get(cell.id);
      const known = before?.finished === cell.dateFinished ? before : undefined;
      const source = { text: cell.text, finished: cell.dateFinished, ...known, group: known?.group ?? runGroup() };
      next.set(cell.id, source);
      const finished = time(cell.dateFinished);
      return source.text === cell.text && !(finished && time(cell.dateUpdated) > finished);
    });
    previous = next;
    return { valid, sources: next };
  });
}

function read(key: string): Snapshot | undefined {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return;
    const snapshot: Snapshot = JSON.parse(raw);
    if (Number.isFinite(snapshot.saved) && Array.isArray(snapshot.tables) && snapshot.tables.every(t =>
      typeof t.path === "string" && qualified.test(t.path) && Array.isArray(t.fields) &&
      t.fields.every(f => typeof f.name === "string" && typeof f.type === "string" && typeof f.partition === "boolean")
    )) return snapshot;
  } catch { reportError("Could not read the local Spark workspace."); }
}

function metadata(cells: ZeppelinParagraph[], interpreter: ResultInterpreter) {
  const events: { at: number; namespace?: string; apply: (tables: Map<string, Table>) => void }[] = [];
  for (const cell of cells) {
    if (cell.status !== "FINISHED" || cell.results?.code === "ERROR" ||
        interpreter(cell) !== "spark.sql") continue;
    const sql = (cell.text ?? "").replace(/^\s*%[\w.-]+\s+/, "").trim().replace(/`([\w$]+)`/g, "$1");
    const show = /^show\s+tables(?:\s+(?:in|from)\s+([\w$]+(?:\.[\w$]+)?))?\s*;?$/i.exec(sql);
    const describe = /^desc(?:ribe)?(?:\s+table)?\s+([\w$.]+)\s*;?$/i.exec(sql);
    if (!show && !describe) continue;
    const data = cell.results?.msg?.find(m => m.type === "TABLE")?.data;
    if (!data) continue;
    const { headers, rows } = parseTsv(data);
    const header = headers.map(h => h.toLowerCase()).join(",");
    if (show && /^(namespace|database),tablename,istemporary$/.test(header)) {
      const names = new Map<string, string>();
      for (const [db, name, temp] of rows) {
        const ns = show[1] || db;
        if (temp?.toLowerCase() !== "false" || !name || !identifier.test(name) || !qualified.test(`${ns}.${name}`)) continue;
        const path = `${ns}.${name}`;
        names.set(path.toLowerCase(), path);
      }
      const ns = show[1]?.toLowerCase();
      events.push({ at: time(cell.dateFinished), namespace: ns, apply(tables) {
        if (ns) for (const id of tables.keys()) {
          if (id.slice(0, id.lastIndexOf(".")) === ns && !names.has(id)) tables.delete(id);
        }
        for (const [id, path] of names) if (!tables.has(id)) tables.set(id, { path, fields: [] });
      } });
    }
    if (!describe || !qualified.test(describe[1]) || !/^col_name,data_type(?:,comment)?$/.test(header)) continue;
    const fields = new Map<string, Field>();
    let partitions = false;
    for (const [name, type] of rows) {
      if (name === "# Partition Information") { partitions = true; continue; }
      if (name.startsWith("# col_name")) continue;
      if (!name || name.startsWith("#")) break;
      if (type && identifier.test(name)) fields.set(name, { name, type, partition: partitions });
    }
    const path = describe[1];
    events.push({ at: time(cell.dateFinished), apply(tables) {
      tables.set(path.toLowerCase(), { path, fields: [...fields.values()] });
    } });
  }
  return events.sort((a, b) => a.at - b.at);
}

/** `runGroup` gives the default group that a run uses now, or undefined while the app does not know it. */
export function sparkWorkspace(
  key: string, cells: () => ZeppelinParagraph[], resolver: () => InterpreterResolver, runGroup: () => DefaultGroup = () => undefined,
) {
  const storageKey = PREFIX + key;
  const [saved, setSaved] = createSignal(read(storageKey));
  const [invalid, setInvalid] = createSignal(false);
  const reset = () => { setSaved(undefined); setInvalid(true); };
  const handlers = resets.get(storageKey) ?? new Set();
  handlers.add(reset);
  resets.set(storageKey, handlers);
  onCleanup(() => {
    handlers.delete(reset);
    if (!handlers.size) resets.delete(storageKey);
  });
  const results = verifiedResults(cells, runGroup);
  const verified = () => results().valid;
  const interpreter: ResultInterpreter = cell => resolver()(cell.text, results().sources.get(cell.id)?.group);
  type Query = { id: string; sql: string; finished: number; duration?: number };
  const queries = createMemo<Query[]>(previous => {
    if (invalid()) return [];
    const history = new Map(previous.map(q => [q.id, q]));
    for (const cell of verified()) {
      if (!cell.text || cell.text.length > MAX_QUERY_LENGTH || cell.results?.code === "ERROR") continue;
      const finished = time(cell.dateFinished);
      if (!finished) continue;
      const id = JSON.stringify([cell.id, finished]);
      if (interpreter(cell) !== "spark.sql") {
        // The app can learn after the end of a run that another client changed the default.
        history.delete(id);
        continue;
      }
      const start = time(cell.dateStarted);
      const duration = start && start <= finished ? finished - start : undefined;
      if (!history.has(id)) history.set(id, { id, finished, duration, sql: cell.text.replace(/^\s*%[\w.-]+\s+/, "") });
    }
    return [...history.values()].sort((a, b) => b.finished - a.finished).slice(0, QUERY_LIMIT);
  }, []);
  const shared = createMemo(() => {
    const match = /^note:([^:]+):(.+)$/.exec(key);
    if (!match || invalid()) return [];
    const tables = new Map<string, Table>();
    for (const snapshot of snapshots(match[1])) {
      if (snapshot.shared !== true || snapshot.note === match[2]) continue;
      for (const table of snapshot.tables) {
        const id = table.path.toLowerCase();
        if (!tables.has(id)) tables.set(id, table);
      }
    }
    return [...tables.values()];
  });
  const current = createMemo(() => metadata(verified(), interpreter));
  const listed = createMemo(() => new Set(current().map(event => event.namespace).filter(ns => ns !== undefined)));
  const tables = createMemo(() => {
    if (invalid()) return [];
    const all = new Map(saved()?.tables.map(t => [t.path.toLowerCase(), t]));
    for (const event of current()) event.apply(all);
    return sortByName([...all.values()], (table) => table.path);
  });
  function save() {
    const snapshot = { saved: Date.now(), tables: tables(), shared: read(storageKey)?.shared };
    const raw = JSON.stringify(snapshot);
    if (new Blob([raw]).size > MAX_BYTES) return reportError("The workspace exceeds the 512 KiB local limit.");
    try {
      localStorage.setItem(storageKey, raw);
      setSaved(snapshot);
      changed(n => n + 1);
    } catch { reportError("Could not save the local Spark workspace."); }
  }
  function clear() {
    try {
      localStorage.removeItem(storageKey);
      setSaved(undefined);
      changed(n => n + 1);
    } catch { reportError("Could not clear the local Spark workspace."); }
  }
  return { tables, shared, queries, save, clear, invalid, verified, interpreter, listed, savedAt: () => saved()?.saved };
}

export type SparkWorkspace = ReturnType<typeof sparkWorkspace>;
