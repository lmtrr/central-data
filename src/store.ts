import { invoke } from "@tauri-apps/api/core";
import { createStore } from "solid-js/store";
import { createSignal } from "solid-js";
import type { Connection, ConnectionType } from "./connections/types";
import { migrateConnection } from "./connections/migrate";
import type { ConnectionGroup } from "./connections/groups";
import { reportError, reportInfo } from "./status";

type TabKind = "connection" | "file" | "settings" | "note";

export interface OpenTab {
  key: string;
  kind: TabKind;
  title: string;
  connectionType?: ConnectionType;
  filePath?: string;
  connectionId?: string;
  noteId?: string;
}

interface UiState {
  connections: Connection[];
  groups: ConnectionGroup[];
  tabs: OpenTab[];
  activeTab: string | null;
  toolWindowWidth: number;
  sidebarVisible: boolean;
  settings: Record<string, unknown>;
  backStack: string[];
  forwardStack: string[];
}

const STORE_FILE = "connections.json";
const STATE_KEY = "state";
const BACKUP_KEY_PREFIX = "backup:";
const SCHEMA_VERSION = 1;
const SAVE_DELAY_MS = 200;

export const [state, setState] = createStore<UiState>({
  connections: [],
  groups: [],
  tabs: [],
  activeTab: null,
  toolWindowWidth: 280,
  sidebarVisible: true,
  settings: {},
  backStack: [],
  forwardStack: [],
});

let storePromise: Promise<{ get(k: string): Promise<unknown>; set(k: string, v: unknown): Promise<void>; save(): Promise<void> }> | null = null;

async function persistentStore() {
  if (!storePromise) {
    storePromise = import("@tauri-apps/plugin-store").then((m) => m.Store.load(STORE_FILE)).catch(error => {
      storePromise = null;
      throw error;
    });
  }
  return storePromise;
}

let canSave = true;

/** Goes up each time connections come from the saved state or from an import. */
export const [connectionLoads, setConnectionLoads] = createSignal(0);

export const isFilled = (value: unknown) => typeof value === "string" && value.trim() !== "";

export const hasNoteFields = (tab: OpenTab) => isFilled(tab.noteId) && tab.key === `note:${tab.connectionId}:${tab.noteId}`;

function restoreState(saved: unknown) {
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) throw new Error("Invalid saved state");
  const s = saved as Partial<UiState> & { schemaVersion?: number };
  if (s.schemaVersion !== undefined && s.schemaVersion !== SCHEMA_VERSION) throw new Error("Unsupported settings version");
  if (s.sidebarVisible !== undefined && typeof s.sidebarVisible !== "boolean") throw new Error("Invalid sidebar visibility");
  if (s.toolWindowWidth !== undefined && (!Number.isFinite(s.toolWindowWidth) || s.toolWindowWidth <= 0)) {
    throw new Error("Invalid tool window width");
  }
  for (const entries of [s.connections, s.groups]) {
    if (entries !== undefined && (!Array.isArray(entries) || entries.some(entry =>
      !entry || typeof entry.id !== "string" || !entry.id.trim() || typeof entry.name !== "string"))) throw new Error("Invalid connection data");
    if (entries && new Set(entries.map(entry => entry.id)).size !== entries.length) throw new Error("Duplicate IDs");
  }
  if (s.settings !== undefined && (!s.settings || typeof s.settings !== "object" || Array.isArray(s.settings))) {
    throw new Error("Invalid settings");
  }
  const connections = (s.connections ?? []).map(migrateConnection);
  const seen = new Set<string>();
  const tabs = (s.tabs ?? []).filter(tab => {
    if (!tab || typeof tab.key !== "string" || typeof tab.title !== "string" || seen.has(tab.key)) return false;
    if (tab.kind === "note") {
      if (!hasNoteFields(tab)) return false;
      if (!connections.some(c => c.id === tab.connectionId && c.type === "zeppelin")) return false;
    }
    if (tab.kind === "connection" && !connections.some(c => connectionTabKey(c.id) === tab.key)) return false;
    if (!["note", "connection", "file", "settings"].includes(tab.kind)) return false;
    seen.add(tab.key);
    return true;
  });
  setState({
    connections, tabs, groups: s.groups ?? [],
    activeTab: tabs.some(tab => tab.key === s.activeTab) ? s.activeTab : tabs[0]?.key ?? null,
    toolWindowWidth: s.toolWindowWidth ?? 280,
    sidebarVisible: s.sidebarVisible ?? true,
    settings: s.settings ?? {},
  });
  setConnectionLoads((n) => n + 1);
}

type SavedStateProblem =
  | { kind: "damaged"; file: string; restored: boolean }
  | { kind: "unreadable"; reason: string };

function damageMessage(problem: Extract<SavedStateProblem, { kind: "damaged" }>): string {
  const outcome = problem.restored
    ? "The app restored the copy of its last start. Check the newest changes."
    : "The app has no copy, so it starts with new settings.";
  return `The saved connections and settings were damaged. ${outcome} The damaged file is ${problem.file} in the data folder of the app.`;
}

async function savedStateProblem(): Promise<SavedStateProblem | null> {
  try { return await invoke<SavedStateProblem | null>("saved_state_problem"); }
  catch { return null; }
}

async function backUpSavedState() {
  try { await invoke("back_up_saved_state"); }
  catch { reportInfo("Could not write the safety copy of the settings."); }
}

export type LoadResult = "loaded" | "failed" | "invalid";

let unreadable: unknown;

export async function loadState(): Promise<LoadResult> {
  canSave = false;
  unreadable = undefined;
  const problem = await savedStateProblem();
  if (problem?.kind === "unreadable") {
    reportError(`Could not read saved connections: ${problem.reason}. Settings will not be saved.`);
    return "failed";
  }
  if (problem) reportError(damageMessage(problem));
  let saved: unknown;
  try {
    saved = await (await persistentStore()).get(STATE_KEY);
    if (saved != null) {
      restoreState(saved);
      await backUpSavedState();
    }
    canSave = true;
    return "loaded";
  } catch {
    reportError("Could not read saved connections. Restart the app before making changes. Settings will not be saved.");
    if (saved == null) return "failed";
    unreadable = saved;
    return "invalid";
  }
}

/** Keeps a copy of the state that restoreState refused, then lets the app save again. */
export async function resetUnreadableState(): Promise<void> {
  if (unreadable === undefined) return;
  const store = await persistentStore();
  await store.set(`${BACKUP_KEY_PREFIX}${new Date().toISOString()}`, unreadable);
  await store.save();
  unreadable = undefined;
  canSave = true;
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
let pending = false;
let writing: Promise<void> | undefined;

export function saveState(): void {
  if (!canSave) return;
  pending = true;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void flushState().catch(() => reportError("Could not save connections and settings.")), SAVE_DELAY_MS);
}

async function writePending() {
  while (pending && canSave) {
    pending = false;
    try {
      const s = await persistentStore();
      await s.set(STATE_KEY, {
        schemaVersion: SCHEMA_VERSION,
        connections: state.connections,
        groups: state.groups,
        tabs: state.tabs,
        activeTab: state.activeTab,
        toolWindowWidth: state.toolWindowWidth,
        sidebarVisible: state.sidebarVisible,
        settings: state.settings,
      });
      await s.save();
    } catch (error) {
      pending = true;
      throw error;
    }
  }
}

export async function flushState() {
  clearTimeout(saveTimer);
  while (writing || (pending && canSave)) {
    writing ??= writePending().finally(() => { writing = undefined; });
    await writing;
  }
}

export function connectionById(id: string): Connection | undefined {
  return state.connections.find((c) => c.id === id);
}

export function setting<T>(key: string, fallback: T): T {
  const v = state.settings[key];
  return (v === undefined ? fallback : v) as T;
}

export function setSetting(key: string, value: unknown): void {
  // A path to the key would merge an object with the old one.
  setState("settings", { [key]: value });
  saveState();
}

export const SETTINGS_TAB_KEY = "settings";
export const connectionTabKey = (id: string) => `conn:${id}`;

export const TREE_EXPANDED_KEY = "treeExpanded";
