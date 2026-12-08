import { CONNECTION_TYPE_LABELS, type Connection } from "./types";

export interface ConnectionGroup {
  id: string;
  name: string;
  parentId?: string;
}

// "added" keeps the order in which the user made the items.
export type SortMode = "added" | "name" | "type";

export const SORT_MODES: { value: SortMode; label: string }[] = [
  { value: "added", label: "Date Added" },
  { value: "name", label: "Name" },
  { value: "type", label: "Kind" },
];

const COPY_SUFFIX = " copy";
const PATH_SEPARATOR = " / ";
const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
const byType = (a: Connection, b: Connection) =>
  CONNECTION_TYPE_LABELS[a.type].localeCompare(CONNECTION_TYPE_LABELS[b.type]) || byName(a, b);

const groupById = (groups: ConnectionGroup[], id: string | undefined) => groups.find((g) => g.id === id);

/** The id of the group that holds the connection, or null for the top level. */
export function containerOf(conn: Connection, groups: ConnectionGroup[]): string | null {
  return groupById(groups, conn.groupId)?.id ?? null;
}

export function childGroups(groups: ConnectionGroup[], parentId: string | null, sort: SortMode): ConnectionGroup[] {
  const children = groups.filter((g) => (groupById(groups, g.parentId)?.id ?? null) === parentId);
  return sort === "added" ? children : [...children].sort(byName);
}

export function childConnections(
  connections: Connection[], groups: ConnectionGroup[], groupId: string | null, sort: SortMode,
): Connection[] {
  const children = connections.filter((c) => containerOf(c, groups) === groupId);
  if (sort === "added") return children;
  return [...children].sort(sort === "name" ? byName : byType);
}

/** True when the group is the ancestor or is inside the ancestor. */
export function isInsideGroup(groups: ConnectionGroup[], groupId: string, ancestorId: string): boolean {
  const seen = new Set<string>();
  let current = groupById(groups, groupId);
  while (current && !seen.has(current.id)) {
    if (current.id === ancestorId) return true;
    seen.add(current.id);
    current = groupById(groups, current.parentId);
  }
  return false;
}

export function groupPath(groups: ConnectionGroup[], groupId: string): string {
  const names: string[] = [];
  const seen = new Set<string>();
  let current = groupById(groups, groupId);
  while (current && !seen.has(current.id)) {
    names.unshift(current.name);
    seen.add(current.id);
    current = groupById(groups, current.parentId);
  }
  return names.join(PATH_SEPARATOR);
}

/** The base name, or the base name with the first free number: "New Group", "New Group 2". */
export function numberedName(base: string, existing: string[]): string {
  if (!existing.includes(base)) return base;
  let n = 2;
  while (existing.includes(`${base} ${n}`)) n++;
  return `${base} ${n}`;
}

export function copyName(name: string, existing: string[]): string {
  return numberedName(`${name}${COPY_SUFFIX}`, existing);
}
