import { createSignal } from "solid-js";
import { reportError } from "../status";
import { qualified, type WorkspaceTable } from "./tableMetadata";

type Snapshot = { saved: number; tables: WorkspaceTable[]; shared?: boolean };

const MAX_BYTES = 512 * 1024;
const PREFIX = "zeppelin.workspace.v1:";
const resets = new Map<string, Set<() => void>>();
const [revision, changed] = createSignal(0);

/** Gives the saved tables of the notes, newest first. */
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
  const open = [...resets].filter(([key]) => key.startsWith(prefix));
  open.flatMap(([, handlers]) => [...handlers]).forEach(reset => { reset(); });
  if (typeof localStorage === "undefined") return;
  try {
    Object.keys(localStorage).filter(key => key.startsWith(prefix)).forEach(key => { localStorage.removeItem(key); });
    changed(n => n + 1);
  } catch { reportError("Could not clear saved Spark metadata for this connection."); }
}

/** Runs `reset` when the user removes the connection. Gives the function that stops this. */
export function onForget(note: string, reset: () => void): () => void {
  const key = PREFIX + note;
  const handlers = resets.get(key) ?? new Set();
  handlers.add(reset);
  resets.set(key, handlers);
  return () => {
    handlers.delete(reset);
    if (!handlers.size) resets.delete(key);
  };
}

export const readSnapshot = (note: string) => read(PREFIX + note);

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

/** Gives undefined when the app could not save the tables. */
export function saveSnapshot(note: string, tables: WorkspaceTable[]): Snapshot | undefined {
  const snapshot = { saved: Date.now(), tables, shared: readSnapshot(note)?.shared };
  const raw = JSON.stringify(snapshot);
  if (new Blob([raw]).size > MAX_BYTES) {
    reportError("The workspace exceeds the 512 KiB local limit.");
    return;
  }
  try {
    localStorage.setItem(PREFIX + note, raw);
    changed(n => n + 1);
    return snapshot;
  } catch { reportError("Could not save the local Spark workspace."); }
}

/** Gives false when the app could not remove the tables. */
export function removeSnapshot(note: string): boolean {
  try {
    localStorage.removeItem(PREFIX + note);
    changed(n => n + 1);
    return true;
  } catch {
    reportError("Could not clear the local Spark workspace.");
    return false;
  }
}
