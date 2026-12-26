import { batch } from "solid-js";
import type { Connection } from "./connections/types";
import { addRecentConnection, addRecentItem, removeRecentItem, setRecentItemTitle } from "./recentItems";
import { connectionTabKey, SETTINGS_TAB_KEY, type OpenTab } from "./openTab";
import { connectionById, saveState, setState, state } from "./store";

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
  openTab({ key: connectionTabKey(conn.id), kind: "connection", title: conn.name, connectionType: conn.type });
  addRecentConnection(conn.id);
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
    // Without the closed tab, two visits of the same tab can be next to each other.
    const remaining = state[stack].filter(k => k !== key).filter((k, i, keys) => k !== keys[i - 1]);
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

// Without a batch, each tab that becomes active for a moment loads its content.
function closeTabs(tabs: OpenTab[]): void {
  const keys = tabs.map((tab) => tab.key);
  batch(() => keys.forEach(closeTab));
}

export function closeOtherTabs(key: string): void {
  closeTabs(state.tabs.filter((tab) => tab.key !== key));
}

export function closeTabsToRight(key: string): void {
  const index = state.tabs.findIndex((t) => t.key === key);
  if (index >= 0) closeTabs(state.tabs.slice(index + 1));
}

export function closeAllTabs(): void {
  closeTabs(state.tabs);
}
