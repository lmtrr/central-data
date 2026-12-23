import type { MenuItem } from "./components/PopupMenu";
import { savedPins, setPins, setSetting, setting, TREE_EXPANDED_KEY } from "./store";

export const PIN_LABEL = "Pin Folder";
export const UNPIN_LABEL = "Unpin Folder";

/** The pinned folders of a connection, in the order in which the user pinned them. */
export function pinnedFolders(connId: string): string[] {
  const folders = savedPins()[connId];
  return Array.isArray(folders) ? folders.filter((folder) => typeof folder === "string") : [];
}

export function isPinned(connId: string, folder: string): boolean {
  return pinnedFolders(connId).includes(folder);
}

export function togglePin(connId: string, folder: string): void {
  const folders = pinnedFolders(connId);
  if (folders.includes(folder)) {
    setPins(connId, folders.filter((other) => other !== folder));
    return;
  }
  setPins(connId, [...folders, folder]);
  if (folders.length === 0) showInTree(connId);
}

function showInTree(connId: string): void {
  setSetting(TREE_EXPANDED_KEY, { ...setting<Record<string, boolean>>(TREE_EXPANDED_KEY, {}), [connId]: true });
}

/** The last name in the path, or the whole path for a root. */
export function folderLabel(folder: string): string {
  return folder.split("/").filter(Boolean).at(-1) ?? folder;
}

export function pinMenuItem(connId: string, folder: string): MenuItem {
  return { label: isPinned(connId, folder) ? UNPIN_LABEL : PIN_LABEL, onClick: () => togglePin(connId, folder) };
}
