import type { MenuItem } from "./components/PopupMenu";
import { setSetting, setting, TREE_EXPANDED_KEY } from "./store";

const PIN_LABEL = "Pin Folder";
export const UNPIN_LABEL = "Unpin Folder";
const PINNED_FOLDERS_KEY = "pinnedFolders";

/** The saved value for each connection. The caller must check it, because saved data can be damaged. */
function savedPins(): Record<string, unknown> {
  const saved = setting<unknown>(PINNED_FOLDERS_KEY, {});
  return saved && typeof saved === "object" && !Array.isArray(saved) ? saved as Record<string, unknown> : {};
}

function setPins(connId: string, folders: string[]): void {
  const pins = { ...savedPins() };
  if (folders.length > 0) pins[connId] = folders;
  else delete pins[connId];
  setSetting(PINNED_FOLDERS_KEY, pins);
}

/** Removes the pins of a connection. */
export function forgetPins(connId: string): void {
  if (connId in savedPins()) setPins(connId, []);
}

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

/** Changes the pins of a folder and of all folders below it. `next` is the new path of the folder, and null removes the pins. */
export function replacePinnedFolder(connId: string, folder: string, next: string | null): void {
  const below = folder.endsWith("/") ? folder : `${folder}/`;
  const isInside = (pinned: string) => pinned === folder || pinned.startsWith(below);
  const folders = pinnedFolders(connId);
  if (!folders.some(isInside)) return;
  const kept = next === null
    ? folders.filter((pinned) => !isInside(pinned))
    : folders.map((pinned) => (isInside(pinned) ? next + pinned.slice(folder.length) : pinned));
  // The new path can have a pin already, from a folder that another program removed.
  setPins(connId, [...new Set(kept)]);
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
