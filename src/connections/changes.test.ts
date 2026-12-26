import { beforeEach, expect, it, vi } from "vitest";
import { setState, state } from "../store";
import { openConnectionTab } from "../tabs";
import { addGroup, moveConnection, moveGroup, removeConnection, removeGroup, renameConnection, renameGroup, setSecretsLeft, upsertConnection } from "./changes";
import type { Connection } from "./types";

const forgetWorkspaces = vi.hoisted(() => vi.fn());
vi.mock("../zeppelin/workspaceStore", () => ({ forgetWorkspaces }));

const conn = (id: string, more: Partial<Connection> = {}): Connection =>
  ({ id, name: id, type: "yarn", url: `http://${id}:8088`, authType: "none", ...more });
const names = () => state.connections.map((c) => c.name);

beforeEach(() => {
  forgetWorkspaces.mockReset();
  setState({
    connections: [conn("a", { groupId: "inner" }), conn("b", { groupId: "outer" }), conn("c")],
    groups: [{ id: "outer", name: "Outer" }, { id: "inner", name: "Inner", parentId: "outer" }, { id: "leaf", name: "Leaf", parentId: "inner" }],
    tabs: [], activeTab: null,
  });
});

it("renames a connection and its tab, and ignores an empty name", () => {
  for (const id of ["a", "b"]) openConnectionTab(state.connections.find((c) => c.id === id)!);
  renameConnection("a", "  Prod ");
  renameConnection("b", "  ");
  renameConnection("missing", "x");
  expect(names()).toEqual(["Prod", "b", "c"]);
  expect(state.tabs.map((t) => t.title)).toEqual(["Prod", "b"]);
});

it("changes the mark of an unused password only for a connection that still exists", () => {
  setSecretsLeft("a", true);
  setSecretsLeft("missing", true);
  expect(state.connections.map((c) => c.secretsLeft)).toEqual([true, undefined, undefined]);
});

it("moves only the given connection, also to the top level", () => {
  moveConnection("c", "leaf");
  moveConnection("a", null);
  expect(state.connections.map((c) => c.groupId)).toEqual([undefined, "outer", "leaf"]);
});

it("removes the spaces around the name of a group, and keeps the name when the new one is empty", () => {
  const id = addGroup(" Team ");
  const name = () => state.groups.find((g) => g.id === id)!.name;
  expect(name()).toBe("Team");
  renameGroup(id, "  ");
  expect(name()).toBe("Team");
  renameGroup(id, " Data ");
  expect(state.groups.map((g) => g.name)).toEqual(["Outer", "Inner", "Leaf", "Data"]);
});

it("does not move a group into itself or into a group below it", () => {
  expect(moveGroup("outer", "leaf")).toBe(false);
  expect(moveGroup("outer", "outer")).toBe(false);
  expect(state.groups[0].parentId).toBeUndefined();
  expect(moveGroup("leaf", "outer")).toBe(true);
  expect(moveGroup("inner", null)).toBe(true);
  expect(state.groups.map((g) => g.parentId)).toEqual([undefined, undefined, "outer"]);
});

it("moves the content of a removed group one level up", () => {
  removeGroup("inner");
  expect(state.groups).toEqual([{ id: "outer", name: "Outer" }, { id: "leaf", name: "Leaf", parentId: "outer" }]);
  expect(state.connections.map((c) => c.groupId)).toEqual(["outer", "outer", undefined]);
  removeGroup("outer");
  expect(state.groups.map((g) => g.parentId)).toEqual([undefined]);
  expect(state.connections.map((c) => c.groupId)).toEqual([undefined, undefined, undefined]);
});

it("closes the tabs of a removed connection only", () => {
  for (const c of state.connections) openConnectionTab(c);
  setState("tabs", state.tabs.length, { key: "note:a:1", kind: "note", title: "Note", connectionId: "a", noteId: "1" });
  removeConnection("a");
  expect(names()).toEqual(["b", "c"]);
  expect(state.tabs.map((t) => t.title)).toEqual(["b", "c"]);
});

it.each<[string, Partial<Connection>, boolean]>([
  ["the address", { url: "http://other:8080" }, true],
  ["the user", { zeppelinUser: "other" }, true],
  ["the login", { zeppelinAnonymous: true }, true],
  ["the proxy login", { authType: "basic" }, true],
  ["the SSH host", { tunnel: { sshHost: "jump" } }, true],
  ["the name", { name: "New name" }, false],
])("forgets the saved tables of Zeppelin only when the change can show other data: %s", (_, change, isNew) => {
  const zeppelin = conn("z", { type: "zeppelin", zeppelinUser: "me", zeppelinAnonymous: false });
  upsertConnection(zeppelin);
  upsertConnection({ ...zeppelin, ...change });
  expect(forgetWorkspaces).toHaveBeenCalledTimes(isNew ? 1 : 0);
});
