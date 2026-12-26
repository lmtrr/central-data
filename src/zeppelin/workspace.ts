import { sortByName } from "../sortOrder";
import { createMemo, createSignal, onCleanup } from "solid-js";
import { codeOf } from "./directive";
import type { InterpreterResolver, ResultInterpreter } from "./interpreters";
import { metadata, time, type WorkspaceTable } from "./tableMetadata";
import type { ZeppelinParagraph } from "./types";
import { onForget, readSnapshot, removeSnapshot, saveSnapshot, snapshots } from "./workspaceStore";

const QUERY_LIMIT = 50;
const MAX_QUERY_LENGTH = 32768;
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

/** `runGroup` gives the default group that a run uses now, or undefined while the app does not know it. */
export function sparkWorkspace(
  key: string, cells: () => ZeppelinParagraph[], resolver: () => InterpreterResolver, runGroup: () => DefaultGroup = () => undefined,
) {
  const [saved, setSaved] = createSignal(readSnapshot(key));
  const [invalid, setInvalid] = createSignal(false);
  onCleanup(onForget(key, () => { setSaved(undefined); setInvalid(true); }));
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
      if (!history.has(id)) history.set(id, { id, finished, duration, sql: codeOf(cell.text) });
    }
    return [...history.values()].sort((a, b) => b.finished - a.finished).slice(0, QUERY_LIMIT);
  }, []);
  const shared = createMemo(() => {
    const match = /^note:([^:]+):(.+)$/.exec(key);
    if (!match || invalid()) return [];
    const others = snapshots(match[1]).filter(snapshot => snapshot.shared === true && snapshot.note !== match[2]);
    // The newest snapshot comes first, so its table wins.
    const tables = new Map<string, WorkspaceTable>();
    for (const table of others.flatMap(snapshot => snapshot.tables)) {
      const id = table.path.toLowerCase();
      if (!tables.has(id)) tables.set(id, table);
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
    const snapshot = saveSnapshot(key, tables());
    if (snapshot) setSaved(snapshot);
  }
  function clear() {
    if (removeSnapshot(key)) setSaved(undefined);
  }
  return { tables, shared, queries, save, clear, invalid, verified, interpreter, listed, savedAt: () => saved()?.saved };
}

export type SparkWorkspace = ReturnType<typeof sparkWorkspace>;
