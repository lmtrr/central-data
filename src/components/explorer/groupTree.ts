import { childConnections, childGroups, containerOf, groupPath, isInsideGroup, type ConnectionGroup, type SortMode } from "../../connections/groups";
import type { Connection } from "../../connections/types";
import { connectionById, setting, state } from "../../store";
import type { DragItem } from "../treeDrag";

const GROUP_KEY_PREFIX = "group:";

export const groupKey = (id: string) => `${GROUP_KEY_PREFIX}${id}`;

/** The id of the group, or null for the key of a connection. */
export const groupIdOf = (key: string) => (key.startsWith(GROUP_KEY_PREFIX) ? key.slice(GROUP_KEY_PREFIX.length) : null);

export const groupById = (id: string | null | undefined) => state.groups.find((g) => g.id === id);
export const groupOf = (conn: Connection) => containerOf(conn, state.groups);
export const parentOf = (group: ConnectionGroup) => groupById(group.parentId)?.id ?? null;
export const sortMode = () => setting<SortMode>("connectionSort", "added");

export const connectionsIn = (groupId: string) => state.connections.filter((conn) => {
  const container = groupOf(conn);
  return container !== null && isInsideGroup(state.groups, container, groupId);
});

export const groupsAt = (parent: string | null) => childGroups(state.groups, parent, sortMode());
export const connectionsAt = (parent: string | null) => childConnections(state.connections, state.groups, parent, sortMode());

/** A connection matches by its name or by the path of its group. */
export function matchesFilter(conn: Connection, filter: string): boolean {
  const hasText = (text: string) => text.toLowerCase().includes(filter.toLowerCase());
  if (filter === "" || hasText(conn.name)) return true;
  const container = groupOf(conn);
  return container !== null && hasText(groupPath(state.groups, container));
}

export function isValidDropTarget(item: DragItem, target: string | null): boolean {
  if (item.kind === "conn") {
    const conn = connectionById(item.id);
    return conn !== undefined && groupOf(conn) !== target;
  }
  const group = groupById(item.id);
  if (!group || parentOf(group) === target) return false;
  return target === null || !isInsideGroup(state.groups, target, item.id);
}
