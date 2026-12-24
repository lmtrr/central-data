import { invoke } from "@tauri-apps/api/core";
import { createStore } from "solid-js/store";
import { batch, createEffect, createSignal, untrack } from "solid-js";
import type { Connection, ConnectionType } from "./connections/types";
import { withHdfsUrls } from "./connections/serviceAddress";
import { copyName, isInsideGroup, type ConnectionGroup } from "./connections/groups";
import { queryClient } from "./queryClient";
import { reportError, reportInfo } from "./status";
import { forgetWorkspaces } from "./zeppelin/workspace";

export type TabKind = "connection" | "file" | "settings" | "note";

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

const isFilled = (value: unknown) => typeof value === "string" && value.trim() !== "";

const hasNoteFields = (tab: OpenTab) => isFilled(tab.noteId) && tab.key === `note:${tab.connectionId}:${tab.noteId}`;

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

export function migrateConnection(c: Connection): Connection {
  const out = { ...c, enabled: c.enabled !== false };
  if (c.type === "zeppelin") {
    if (c.zeppelinAnonymous === undefined) out.zeppelinAnonymous = true;
    if (c.zeppelinNotify === undefined) out.zeppelinNotify = true;
    if (c.zeppelinNotifySec === undefined) out.zeppelinNotifySec = 60;
  }
  return withHdfsUrls(out);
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

const RECENT_CONNECTIONS_KEY = "recentConnections";
const MAX_RECENT_CONNECTIONS = 6;

function recentConnectionIds(): string[] {
  const saved = setting<unknown>(RECENT_CONNECTIONS_KEY, []);
  return Array.isArray(saved) ? saved.filter((id) => typeof id === "string") : [];
}

/** The last opened connections that still exist, the newest first. */
export function recentConnections(): Connection[] {
  return recentConnectionIds().flatMap((id) => connectionById(id) ?? []);
}

function addRecentConnection(id: string): void {
  const ids = recentConnectionIds();
  if (ids[0] === id) return;
  setSetting(RECENT_CONNECTIONS_KEY, [id, ...ids.filter((other) => other !== id)].slice(0, MAX_RECENT_CONNECTIONS));
}

function removeRecentConnection(id: string): void {
  const ids = recentConnectionIds();
  if (!ids.includes(id)) return;
  setSetting(RECENT_CONNECTIONS_KEY, ids.filter((other) => other !== id));
}

const RECENT_ITEMS_KEY = "recentItems";
const MAX_RECENT_ITEMS = 8;

function isRecentItem(tab: OpenTab | null | undefined): tab is OpenTab {
  if (!tab || typeof tab.key !== "string" || typeof tab.title !== "string") return false;
  if (tab.kind === "note") return hasNoteFields(tab);
  return tab.kind === "file" && isFilled(tab.filePath);
}

function savedRecentItems(): OpenTab[] {
  const saved = setting<unknown>(RECENT_ITEMS_KEY, []);
  if (!Array.isArray(saved)) return [];
  const byKey = new Map(saved.filter(isRecentItem).map((item) => [item.key, item]));
  return [...byKey.values()];
}

function canOpen(item: OpenTab): boolean {
  if (item.kind === "file") return true;
  const conn = connectionById(item.connectionId!);
  return conn?.type === "zeppelin" && conn.enabled !== false;
}

/** The last opened notes and files, the newest first. The notes of a disabled connection stay in the saved list. */
export function recentItems(): OpenTab[] {
  return savedRecentItems().filter(canOpen);
}

function addRecentItem(tab: OpenTab): void {
  if (!isRecentItem(tab)) return;
  const items = savedRecentItems();
  if (items[0]?.key === tab.key && items[0].title === tab.title) return;
  setSetting(RECENT_ITEMS_KEY, [{ ...tab }, ...items.filter((item) => item.key !== tab.key)].slice(0, MAX_RECENT_ITEMS));
}

function removeRecentItems(isRemoved: (item: OpenTab) => boolean): void {
  const items = savedRecentItems();
  if (!items.some(isRemoved)) return;
  setSetting(RECENT_ITEMS_KEY, items.filter((item) => !isRemoved(item)));
}

export function removeRecentItem(key: string): void {
  removeRecentItems((item) => item.key === key);
}

/** Removes the recent notes of the connection that are not in the given notes. */
export function keepRecentNotes(connId: string, noteIds: ReadonlySet<string>): void {
  removeRecentItems((item) => item.connectionId === connId && !noteIds.has(item.noteId!));
}

export function clearRecentItems(): void {
  removeRecentItems(() => true);
}

function setRecentItemTitle(key: string, title: string): void {
  const items = savedRecentItems();
  if (!items.some((item) => item.key === key && item.title !== title)) return;
  setSetting(RECENT_ITEMS_KEY, items.map((item) => (item.key === key ? { ...item, title } : item)));
}

export const TREE_EXPANDED_KEY = "treeExpanded";
const PINNED_FOLDERS_KEY = "pinnedFolders";

/** The saved value for each connection. The caller must check it, because saved data can be damaged. */
export function savedPins(): Record<string, unknown> {
  const saved = setting<unknown>(PINNED_FOLDERS_KEY, {});
  return saved && typeof saved === "object" && !Array.isArray(saved) ? saved as Record<string, unknown> : {};
}

export function setPins(connId: string, folders: string[]): void {
  const pins = { ...savedPins() };
  if (folders.length > 0) pins[connId] = folders;
  else delete pins[connId];
  setSetting(PINNED_FOLDERS_KEY, pins);
}

export function upsertConnection(conn: Connection): void {
  const index = state.connections.findIndex((c) => c.id === conn.id);
  const old = state.connections[index];
  if (old?.type === "zeppelin" && (old.url !== conn.url || old.type !== conn.type ||
      old.authType !== conn.authType || old.username !== conn.username || old.zeppelinUser !== conn.zeppelinUser ||
      old.zeppelinAnonymous !== conn.zeppelinAnonymous || old.tunnel?.sshHost !== conn.tunnel?.sshHost)) {
    forgetWorkspaces(conn.id);
  }
  const hasOtherServer = old && (old.type !== conn.type || old.url !== conn.url || old.tunnel?.sshHost !== conn.tunnel?.sshHost);
  if (hasOtherServer) removeRecentItems((item) => item.connectionId === conn.id);
  const hasOtherFolders = old && (old.type !== conn.type || old.s3?.bucket !== conn.s3?.bucket ||
    old.azure?.container !== conn.azure?.container);
  if (hasOtherFolders && conn.id in savedPins()) setPins(conn.id, []);
  if (index >= 0) setState("connections", index, conn);
  else setState("connections", state.connections.length, conn);
  // The tab of a connection shows the name of the connection.
  setState("tabs", (t) => t.key === connectionTabKey(conn.id), "title", conn.name);
  saveState();
}

export function renameConnection(id: string, name: string): void {
  const conn = connectionById(id);
  const clean = name.trim();
  if (!conn || clean === "" || clean === conn.name) return;
  upsertConnection({ ...conn, name: clean });
}

// The keychain can answer after a later edit or a removal, so this changes only one field of a connection that still exists.
export function setSecretsLeft(id: string, secretsLeft: true | undefined): void {
  if (!connectionById(id)) return;
  setState("connections", (c) => c.id === id, "secretsLeft", secretsLeft);
  saveState();
}

export function moveConnection(id: string, groupId: string | null): void {
  const conn = connectionById(id);
  if (!conn) return;
  upsertConnection({ ...conn, groupId: groupId ?? undefined });
}

/** Adds the connections and groups that are not in the app. The result is the number of new connections. */
export function addImported(file: { connections: Connection[]; groups: ConnectionGroup[] }): number {
  const isNew = (known: { id: string }[]) => {
    const ids = new Set(known.map((k) => k.id));
    // The check also skips a second item with the same ID in the file.
    return ({ id }: { id: string }) => !ids.has(id) && ids.add(id);
  };
  const connections = file.connections.filter(isNew(state.connections)).map(migrateConnection);
  setState({
    connections: [...state.connections, ...connections],
    groups: [...state.groups, ...file.groups.filter(isNew(state.groups))],
  });
  setConnectionLoads((n) => n + 1);
  saveState();
  return connections.length;
}

/** Makes a copy next to the connection. The passwords are not part of the state; the caller copies them. */
export function duplicateConnection(id: string): Connection | undefined {
  const conn = connectionById(id);
  if (!conn) return undefined;
  const copy: Connection = {
    ...conn,
    id: crypto.randomUUID(),
    name: copyName(conn.name, state.connections.map((c) => c.name)),
  };
  upsertConnection(copy);
  return copy;
}

export function addGroup(name: string, parentId?: string): string {
  const group: ConnectionGroup = { id: crypto.randomUUID(), name: name.trim(), ...(parentId ? { parentId } : {}) };
  setState("groups", state.groups.length, group);
  saveState();
  return group.id;
}

export function renameGroup(id: string, name: string): void {
  const clean = name.trim();
  if (clean === "") return;
  setState("groups", (g) => g.id === id, "name", clean);
  saveState();
}

/** The result is false when the move would put the group into itself. */
export function moveGroup(id: string, parentId: string | null): boolean {
  if (parentId !== null && isInsideGroup(state.groups, parentId, id)) return false;
  setState("groups", (g) => g.id === id, "parentId", parentId ?? undefined);
  saveState();
  return true;
}

/** Removes only the group. Its groups and connections move one level up. */
export function removeGroup(id: string): void {
  const group = state.groups.find((g) => g.id === id);
  if (!group) return;
  const parent = group.parentId;
  setState("connections", (c) => c.groupId === id, "groupId", parent);
  setState("groups", (g) => g.parentId === id, "parentId", parent);
  setState("groups", state.groups.filter((g) => g.id !== id));
  saveState();
}

export function removeConnection(id: string): void {
  forgetWorkspaces(id);
  try {
    // The views close at the end of the batch. An error in a cleanup then cannot stop the changes or the save.
    batch(() => {
      setState("connections", state.connections.filter((c) => c.id !== id));
      removeRecentConnection(id);
      removeRecentItems((item) => item.connectionId === id);
      if (id in savedPins()) setPins(id, []);
      const owned = state.tabs.filter((t) => t.key === `conn:${id}` || t.connectionId === id);
      for (const t of owned) closeTab(t.key);
      saveState();
    });
  } finally {
    // An open view reads its data, so the data goes after the views close.
    queryClient.removeQueries({ queryKey: [id] });
  }
}

const [pendingApp, setPendingApp] = createSignal<Record<string, string>>({});

export function requestAppSelection(connId: string, appId: string): void {
  setPendingApp((p) => ({ ...p, [connId]: appId }));
}

export function pendingAppSelection(connId: string): string | undefined {
  return pendingApp()[connId];
}

export function clearAppSelection(connId: string): void {
  setPendingApp((p) => {
    const n = { ...p };
    delete n[connId];
    return n;
  });
}

/** Runs in the view of a connection. The view can be open already, or it can open after the request. */
export function onAppSelection(connId: string, select: (id: string) => void): void {
  createEffect(() => {
    const id = pendingAppSelection(connId);
    if (id === undefined) return;
    clearAppSelection(connId);
    untrack(() => batch(() => select(id)));
  });
}

/** The name of a table is unique only in its database, so the ID has the two names. */
export function requestTableSelection(connId: string, database: string, table: string): void {
  requestAppSelection(connId, JSON.stringify([database, table]));
}

export function onTableSelection(connId: string, select: (database: string, table: string) => void): void {
  onAppSelection(connId, (id) => {
    const [database, table] = JSON.parse(id) as [string, string];
    select(database, table);
  });
}

export function openTab(tab: OpenTab): void {
  if (!state.tabs.some((t) => t.key === tab.key)) {
    setState("tabs", state.tabs.length, tab);
  }
  addRecentItem(tab);
  activateTab(tab.key);
}

export function moveTab(key: string, toIndex: number): void {
  const from = state.tabs.findIndex((t) => t.key === key);
  const to = Math.min(Math.max(toIndex, 0), state.tabs.length - 1);
  if (from < 0 || from === to) return;
  const tabs = [...state.tabs];
  tabs.splice(to, 0, ...tabs.splice(from, 1));
  setState("tabs", tabs);
  saveState();
}

export function openConnectionTab(conn: Connection): void {
  openTab({ key: `conn:${conn.id}`, kind: "connection", title: conn.name, connectionType: conn.type });
  addRecentConnection(conn.id);
}

const [pendingFolders, setPendingFolders] = createSignal<Record<string, string | undefined>>({});

export function openFolder(conn: Connection, folder: string): void {
  setPendingFolders((folders) => ({ ...folders, [conn.id]: folder }));
  openConnectionTab(conn);
}

/** Runs in the view of a connection. The view can be open already, or it can open after the request. */
export function onFolderRequest(connId: string, open: (folder: string) => void): void {
  createEffect(() => {
    const folder = pendingFolders()[connId];
    if (folder === undefined) return;
    setPendingFolders((folders) => ({ ...folders, [connId]: undefined }));
    untrack(() => open(folder));
  });
}

export function activateTab(key: string): void {
  if (state.activeTab === key) return;
  if (state.activeTab) setState("backStack", state.backStack.length, state.activeTab);
  setState("forwardStack", []);
  setState("activeTab", key);
  saveState();
}

export function navBack(): void {
  const prev = state.backStack[state.backStack.length - 1];
  if (!prev || !state.tabs.some((t) => t.key === prev)) return;
  setState("backStack", state.backStack.slice(0, -1));
  if (state.activeTab) setState("forwardStack", state.forwardStack.length, state.activeTab);
  setState("activeTab", prev);
  saveState();
}

export function navForward(): void {
  const next = state.forwardStack[state.forwardStack.length - 1];
  if (!next || !state.tabs.some((t) => t.key === next)) return;
  setState("forwardStack", state.forwardStack.slice(0, -1));
  if (state.activeTab) setState("backStack", state.backStack.length, state.activeTab);
  setState("activeTab", next);
  saveState();
}

export function openSettingsTab(): void {
  openTab({ key: SETTINGS_TAB_KEY, kind: "settings", title: "Settings" });
}

export type SidebarMode = "connections" | "notebooks" | "databases";

export const [sidebarMode, setSidebarModeRaw] = createSignal<SidebarMode>("connections");

export function toggleSidebar(): void {
  setState("sidebarVisible", !state.sidebarVisible);
  saveState();
}

export function showSidebar(mode: SidebarMode): void {
  if (state.sidebarVisible && sidebarMode() === mode) {
    setState("sidebarVisible", false);
  } else {
    setState("sidebarVisible", true);
  }
  setSidebarModeRaw(mode);
  saveState();
}

const MAX_CLOSED_TABS = 20;
let closedTabs: OpenTab[] = [];

const tabConnectionId = (tab: OpenTab): string | undefined =>
  tab.kind === "connection" ? tab.key.slice("conn:".length) : tab.connectionId;

export function reopenTab(): void {
  const tab = closedTabs.pop();
  if (!tab) return;
  const connId = tabConnectionId(tab);
  const conn = connId === undefined ? undefined : connectionById(connId);
  const isGone = connId !== undefined && !conn;
  if (isGone || state.tabs.some((t) => t.key === tab.key)) { reopenTab(); return; }
  if (tab.kind === "connection" && conn) openConnectionTab(conn);
  else openTab(tab);
}

/** Also changes the title of a closed tab and of a recent item, because the user can open them again. */
export function setTabTitle(key: string, title: string): void {
  closedTabs = closedTabs.map((tab) => (tab.key === key ? { ...tab, title } : tab));
  setRecentItemTitle(key, title);
  if (!state.tabs.some((tab) => tab.key === key && tab.title !== title)) return;
  setState("tabs", (tab) => tab.key === key, "title", title);
  saveState();
}

export function closeTab(key: string): void {
  const index = state.tabs.findIndex((t) => t.key === key);
  if (index < 0) return;
  closedTabs = [...closedTabs, { ...state.tabs[index] }].slice(-MAX_CLOSED_TABS);
  setState("tabs", state.tabs.filter((t) => t.key !== key));
  if (state.activeTab === key) {
    const next = state.tabs[Math.min(index, state.tabs.length - 1)];
    setState("activeTab", next?.key ?? null);
  }
  for (const stack of ["backStack", "forwardStack"] as const) {
    const remaining = state[stack].filter(k => k !== key);
    while (remaining.length && remaining.at(-1) === state.activeTab) remaining.pop();
    setState(stack, remaining);
  }
  saveState();
}

/** Closes the tab of a deleted item, so that the user cannot open it again. */
export function discardTab(key: string): void {
  closeTab(key);
  closedTabs = closedTabs.filter((tab) => tab.key !== key);
  removeRecentItem(key);
}

export function closeOtherTabs(key: string): void {
  for (const t of [...state.tabs]) if (t.key !== key) closeTab(t.key);
}

export function closeTabsToRight(key: string): void {
  const index = state.tabs.findIndex((t) => t.key === key);
  if (index < 0) return;
  for (const t of [...state.tabs.slice(index + 1)]) closeTab(t.key);
}

export function closeAllTabs(): void {
  for (const t of [...state.tabs]) closeTab(t.key);
}
