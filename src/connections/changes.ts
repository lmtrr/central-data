import { batch } from "solid-js";
import { queryClient } from "../queryClient";
import { forgetPins } from "../pinnedFolders";
import { removeRecentConnection, removeRecentItems } from "../recentItems";
import { connectionTabKey } from "../openTab";
import { connectionById, saveState, setConnectionLoads, setState, state } from "../store";
import { closeTab } from "../tabs";
import { forgetWorkspaces } from "../zeppelin/workspaceStore";
import { copyName, isInsideGroup, type ConnectionGroup } from "./groups";
import { migrateConnection } from "./migrate";
import type { Connection } from "./types";

type Part = (conn: Connection) => string | boolean | undefined;

const SERVER_PARTS: Part[] = [(c) => c.type, (c) => c.url, (c) => c.tunnel?.sshHost];
const LOGIN_PARTS: Part[] = [(c) => c.authType, (c) => c.username, (c) => c.zeppelinUser, (c) => c.zeppelinAnonymous];
const FOLDER_PARTS: Part[] = [(c) => c.type, (c) => c.s3?.bucket, (c) => c.azure?.container];

/** Removes the saved data that belongs to the server or to the login from before the change. */
function forgetOldServer(old: Connection, conn: Connection): void {
  const hasOther = (parts: Part[]) => parts.some((part) => part(old) !== part(conn));
  const hasOtherServer = hasOther(SERVER_PARTS);
  if (old.type === "zeppelin" && (hasOtherServer || hasOther(LOGIN_PARTS))) forgetWorkspaces(conn.id);
  if (hasOtherServer) removeRecentItems((item) => item.connectionId === conn.id);
  if (hasOther(FOLDER_PARTS)) forgetPins(conn.id);
}

export function upsertConnection(conn: Connection): void {
  const index = state.connections.findIndex((c) => c.id === conn.id);
  if (index >= 0) forgetOldServer(state.connections[index], conn);
  setState("connections", index >= 0 ? index : state.connections.length, conn);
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
      forgetPins(id);
      const owned = state.tabs.filter((t) => t.key === connectionTabKey(id) || t.connectionId === id);
      for (const t of owned) closeTab(t.key);
      saveState();
    });
  } finally {
    // An open view reads its data, so the data goes after the views close.
    queryClient.removeQueries({ queryKey: [id] });
  }
}
