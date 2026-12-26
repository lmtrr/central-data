import { createSignal } from "solid-js";
import type { ConnectionGroup } from "../../connections/groups";
import type { Connection } from "../../connections/types";
import { pinnedFolders } from "../../pinnedFolders";
import { connectionById, state } from "../../store";
import { createTreeDrag, type DragItem } from "../treeDrag";
import { moveInTree } from "../treeKeys";
import type { ConnectionActions } from "./connectionActions";
import { openConnection, type Explorer } from "./explorer";
import { connectionsIn, groupById, groupKey, groupOf, isValidDropTarget, matchesFilter } from "./groupTree";

export const hasChildren = (conn: Connection) => conn.enabled !== false &&
  (conn.type === "zeppelin" || conn.type === "spark-history" || pinnedFolders(conn.id).length > 0);

/** The filter, the open rows, and the mouse and key actions of the connection tree. */
export function createConnectionTree(explorer: Explorer, actions: ConnectionActions) {
  const { tree, notes } = explorer;
  const [filter, setFilter] = createSignal("");

  const isGroupOpen = (id: string) => filter() !== "" || tree.isOpen(groupKey(id)) !== false;
  const isConnOpen = (conn: Connection) => hasChildren(conn) && tree.isOpen(conn.id) === true;
  const matches = (conn: Connection) => matchesFilter(conn, filter());
  const groupIsShown = (group: ConnectionGroup) => filter() === "" || connectionsIn(group.id).some(matches);
  const isTreeEmpty = () => state.connections.length === 0 && state.groups.length === 0;
  const hasNoMatch = () => filter() !== "" && !isTreeEmpty() && !state.connections.some(matches);

  function toggleGroup(id: string) {
    // The filter keeps all groups open, so a change would show only after the filter is clear.
    if (filter() !== "") return;
    tree.setOpen(groupKey(id), !isGroupOpen(id));
  }

  function toggleConn(conn: Connection) {
    const isOpen = !isConnOpen(conn);
    tree.setOpen(conn.id, isOpen);
    if (isOpen && conn.type === "zeppelin" && !notes.nodes(conn.id)) void notes.load(conn);
  }

  const treeDrag = createTreeDrag({
    isValidTarget: isValidDropTarget,
    onDrop: actions.drop,
    onRestOnGroup: (groupId) => tree.setOpen(groupKey(groupId), true),
  });

  // A press outside the name field ends the rename before the click comes. This click must not open the row.
  let pressedInRename: string | null = null;

  function onRowMouseDown(e: MouseEvent, key: string, item: DragItem) {
    pressedInRename = actions.isRenaming(key) ? key : null;
    treeDrag.start(e, item);
  }

  function onRowClick(e: MouseEvent, key: string, open: () => void) {
    const endedRename = pressedInRename === key;
    pressedInRename = null;
    if (treeDrag.clickIsPartOfDrag() || endedRename || actions.isRenaming(key)) return;
    tree.click(e, key, open);
  }

  function openRow(row: HTMLElement, conn?: Connection, group?: ConnectionGroup): boolean {
    if (conn) openConnection(explorer, conn);
    else if (group) toggleGroup(group.id);
    else row.click();
    return true;
  }

  // The keys of Finder for the rows of the tree.
  function rowAction(e: KeyboardEvent, row: HTMLElement): boolean {
    const command = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    const conn = row.dataset.kind === "conn" ? connectionById(row.dataset.id ?? "") : undefined;
    const group = row.dataset.kind === "group" ? groupById(row.dataset.id) : undefined;
    if (command && e.shiftKey && key === "n") { actions.newGroup(group?.id ?? (conn ? groupOf(conn) : null)); return true; }
    if (command && (key === "o" || key === "arrowdown")) return openRow(row, conn, group);
    if (command && key === "backspace" && conn) { void actions.remove(conn); return true; }
    if (command && key === "backspace" && group) { void actions.removeGroup(group); return true; }
    if (command && key === "d" && conn) { actions.duplicate(conn); return true; }
    if (command) return false;
    if (key !== "enter" && key !== "f2") return moveInTree(e, row);
    if (row.dataset.key && (conn || group)) { actions.startRename(row.dataset.key); return true; }
    return openRow(row, conn, group);
  }

  return {
    filter, setFilter, isGroupOpen, isConnOpen, matches, groupIsShown, isTreeEmpty, hasNoMatch,
    toggleGroup, toggleConn, drag: treeDrag.drag, onRowMouseDown, onRowClick, rowAction,
  };
}

export type ConnectionTree = ReturnType<typeof createConnectionTree>;
