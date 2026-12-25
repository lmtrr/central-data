import { createSignal } from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import { numberedName, type ConnectionGroup } from "../../connections/groups";
import { removeWithPasswords } from "../../connections/passwordRemoval";
import { allAccounts } from "../../connections/secrets";
import type { Connection } from "../../connections/types";
import { confirmDialog } from "../../dialogs";
import { reportError } from "../../status";
import {
  addGroup, duplicateConnection, moveConnection, moveGroup, removeGroup, renameConnection, renameGroup, upsertConnection,
} from "../../connections/changes";
import { state } from "../../store";
import type { DragItem } from "../treeDrag";
import type { Explorer } from "./explorer";
import { groupIdOf, groupKey, groupOf } from "./groupTree";

const NEW_GROUP_NAME = "New Group";

export type ConnectionActions = ReturnType<typeof createConnectionActions>;

/** The changes of the connections and of their groups. */
export function createConnectionActions({ tree, tunnels }: Explorer) {
  const [renaming, setRenaming] = createSignal<string | null>(null);

  function focusRowOf(key: string) {
    queueMicrotask(() => document.querySelector<HTMLElement>(`.tree-item[data-key="${key}"]`)?.focus());
  }

  // As a new folder in Finder: the group gets a default name, and the name is ready for a change.
  function newGroup(parentId: string | null): string {
    const id = addGroup(numberedName(NEW_GROUP_NAME, state.groups.map((g) => g.name)), parentId ?? undefined);
    if (parentId) tree.setOpen(groupKey(parentId), true);
    tree.select(groupKey(id));
    setRenaming(groupKey(id));
    return id;
  }

  function finishRename(key: string, name?: string) {
    setRenaming(null);
    focusRowOf(key);
    if (name === undefined) return;
    const groupId = groupIdOf(key);
    if (groupId === null) renameConnection(key, name);
    else renameGroup(groupId, name);
  }

  function duplicate(conn: Connection) {
    const copy = duplicateConnection(conn.id);
    if (!copy) return;
    const targets = allAccounts(copy.id);
    allAccounts(conn.id).forEach((from, i) => {
      void invoke("secret_copy", { from, to: targets[i] }).catch(reportError);
    });
    tree.select(copy.id);
  }

  async function remove(conn: Connection) {
    const confirmed = await confirmDialog({
      title: `Remove "${conn.name}"?`,
      message: "The connection and its saved passwords are removed from this Mac.",
      confirmLabel: "Remove",
      danger: true,
    });
    if (!confirmed) return;
    try {
      removeWithPasswords(conn);
    } finally {
      void tunnels.closeUnused(conn.id);
    }
  }

  async function removeGroupOnly(group: ConnectionGroup) {
    const confirmed = await confirmDialog({
      title: `Remove the group "${group.name}"?`,
      message: "The connections and the groups in it stay. They move one level up.",
      confirmLabel: "Remove Group",
    });
    if (confirmed) removeGroup(group.id);
  }

  function setEnabled(conn: Connection, enabled: boolean) {
    upsertConnection({ ...conn, enabled });
    if (!enabled) void tunnels.closeUnused(conn.id);
  }

  function setAllOpen(open: boolean) {
    const groups = Object.fromEntries(state.groups.map((g) => [groupKey(g.id), open]));
    // An open connection loads its content, so "Expand All" opens only the groups.
    const connections = open ? {} : Object.fromEntries(state.connections.map((c) => [c.id, false]));
    tree.setAllOpen({ ...groups, ...connections });
  }

  function drop(item: DragItem, target: string | null) {
    if (item.kind === "conn") moveConnection(item.id, target);
    else moveGroup(item.id, target);
    if (target !== null) tree.setOpen(groupKey(target), true);
  }

  return {
    isRenaming: (key: string) => renaming() === key,
    startRename: (key: string) => setRenaming(key),
    finishRename, newGroup, duplicate, remove, removeGroup: removeGroupOnly, setEnabled, setAllOpen, drop,
    moveToNewGroup: (conn: Connection) => moveConnection(conn.id, newGroup(groupOf(conn))),
  };
}
