import { batch, createEffect, createSignal, untrack } from "solid-js";
import type { Connection } from "./connections/types";
import { openConnectionTab } from "./tabs";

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
