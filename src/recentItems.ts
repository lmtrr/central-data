import type { Connection } from "./connections/types";
import { hasNoteFields, isFilled, type OpenTab } from "./openTab";
import { connectionById, setSetting, setting } from "./store";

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

export function addRecentConnection(id: string): void {
  const ids = recentConnectionIds();
  if (ids[0] === id) return;
  setSetting(RECENT_CONNECTIONS_KEY, [id, ...ids.filter((other) => other !== id)].slice(0, MAX_RECENT_CONNECTIONS));
}

export function removeRecentConnection(id: string): void {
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

export function addRecentItem(tab: OpenTab): void {
  if (!isRecentItem(tab)) return;
  const items = savedRecentItems();
  if (items[0]?.key === tab.key && items[0].title === tab.title) return;
  setSetting(RECENT_ITEMS_KEY, [{ ...tab }, ...items.filter((item) => item.key !== tab.key)].slice(0, MAX_RECENT_ITEMS));
}

export function removeRecentItems(isRemoved: (item: OpenTab) => boolean): void {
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

export function setRecentItemTitle(key: string, title: string): void {
  const items = savedRecentItems();
  if (!items.some((item) => item.key === key && item.title !== title)) return;
  setSetting(RECENT_ITEMS_KEY, items.map((item) => (item.key === key ? { ...item, title } : item)));
}
