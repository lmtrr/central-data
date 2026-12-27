import type { ConnectionGroup } from "./connections/groups";
import { migrateConnection } from "./connections/migrate";
import type { Connection } from "./connections/types";
import { connectionTabKey, hasNoteFields, type OpenTab } from "./openTab";

/** The part of the state that stays after the app closes. */
export interface SavedState {
  connections: Connection[];
  groups: ConnectionGroup[];
  tabs: OpenTab[];
  activeTab: string | null;
  toolWindowWidth: number;
  sidebarVisible: boolean;
  settings: Record<string, unknown>;
}

export const SCHEMA_VERSION = 1;
export const DEFAULT_TOOL_WINDOW_WIDTH = 280;

const isObject = (value: unknown) => value !== null && typeof value === "object" && !Array.isArray(value);

function checkEntries(entries: { id: string; name: string }[] | undefined): void {
  if (entries === undefined) return;
  const isValid = (entry: { id: unknown; name: unknown } | null) =>
    entry && typeof entry.id === "string" && entry.id.trim() !== "" && typeof entry.name === "string";
  if (!Array.isArray(entries) || !entries.every(isValid)) throw new Error("Invalid connection data");
  if (new Set(entries.map((entry) => entry.id)).size !== entries.length) throw new Error("Duplicate IDs");
}

function checkWindow({ sidebarVisible, toolWindowWidth }: Partial<SavedState>): void {
  if (sidebarVisible !== undefined && typeof sidebarVisible !== "boolean") throw new Error("Invalid sidebar visibility");
  if (toolWindowWidth !== undefined && !(Number.isFinite(toolWindowWidth) && toolWindowWidth > 0)) {
    throw new Error("Invalid tool window width");
  }
}

function canRestore(tab: OpenTab, connections: Connection[]): boolean {
  switch (tab.kind) {
    case "note": return hasNoteFields(tab) && connections.some((c) => c.id === tab.connectionId && c.type === "zeppelin");
    case "connection": return connections.some((c) => connectionTabKey(c.id) === tab.key);
    default: return ["file", "settings"].includes(tab.kind);
  }
}

function restoredTabs(tabs: (OpenTab | null)[], connections: Connection[]): OpenTab[] {
  const keys = new Set<string>();
  return tabs.filter((tab): tab is OpenTab => {
    if (!tab || typeof tab.key !== "string" || typeof tab.title !== "string") return false;
    if (keys.has(tab.key) || !canRestore(tab, connections)) return false;
    keys.add(tab.key);
    return true;
  });
}

/** Reads the saved state. It throws when the app cannot use the data, and removes only the tabs that it cannot open. */
export function readSavedState(saved: unknown): SavedState {
  if (!isObject(saved)) throw new Error("Invalid saved state");
  const s = saved as Partial<SavedState> & { schemaVersion?: number };
  if (s.schemaVersion !== undefined && s.schemaVersion !== SCHEMA_VERSION) throw new Error("Unsupported settings version");
  if (s.settings !== undefined && !isObject(s.settings)) throw new Error("Invalid settings");
  checkWindow(s);
  checkEntries(s.connections);
  checkEntries(s.groups);
  const connections = (s.connections ?? []).map(migrateConnection);
  const tabs = restoredTabs(s.tabs ?? [], connections);
  const active = tabs.find((tab) => tab.key === s.activeTab) ?? tabs[0];
  return {
    connections, tabs, groups: s.groups ?? [],
    activeTab: active?.key ?? null,
    toolWindowWidth: s.toolWindowWidth ?? DEFAULT_TOOL_WINDOW_WIDTH,
    sidebarVisible: s.sidebarVisible ?? true,
    settings: s.settings ?? {},
  };
}
