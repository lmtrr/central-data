import { beforeEach, expect, it } from "vitest";
import { activateTab, closeTab, navBack, navForward, openConnectionTab, openTab, recentConnections, removeConnection, renameConnection, reopenTab, setSetting, setState, setting, state } from "./store";

beforeEach(() => setState({ tabs: [], activeTab: null, backStack: [], forwardStack: [], settings: {} }));

it("goes back to the previous distinct tab after closing the active tab", () => {
  for (const key of ["a", "b", "c"]) openTab({ key, kind: "file", title: key });
  closeTab("c");
  expect(state.activeTab).toBe("b");
  navBack();
  expect(state.activeTab).toBe("a");
  navForward();
  expect(state.activeTab).toBe("b");
});

it("skips the replacement tab in forward history after closing a tab", () => {
  for (const key of ["a", "b", "c"]) openTab({ key, kind: "file", title: key });
  activateTab("a");
  navBack();
  navBack();
  closeTab("b");
  expect(state.activeTab).toBe("c");
  navForward();
  expect(state.activeTab).toBe("a");
});

it("opens the closed tabs again, the last one first, without the tabs of a removed connection", () => {
  const conn = { id: "c1", name: "lab", type: "zeppelin", authType: "none" } as const;
  setState("connections", [conn]);
  openTab({ key: "file:/a.csv", kind: "file", title: "a.csv", filePath: "/a.csv" });
  openTab({ key: "note:c1:1", kind: "note", title: "Report", connectionId: "c1", noteId: "1" });
  openTab({ key: "conn:c1", kind: "connection", title: "lab" });
  closeTab("conn:c1");
  closeTab("note:c1:1");
  reopenTab();
  expect(state.activeTab).toBe("note:c1:1");

  closeTab("file:/a.csv");
  removeConnection("c1");
  reopenTab();
  expect(state.tabs.map((t) => t.key)).toEqual(["file:/a.csv"]);
  reopenTab();
  expect(state.tabs.filter((t) => t.key.includes("c1"))).toEqual([]);
});

it("replaces a saved setting, so that a removed field does not come back", () => {
  setSetting("widths", { a: 1, b: 2 });
  setSetting("widths", { b: 3 });
  expect(setting("widths", {})).toEqual({ b: 3 });
});

it("gives a reopened tab the present name of its connection", () => {
  setState("connections", [{ id: "c1", name: "old name", type: "kafka", authType: "none" }]);
  openConnectionTab(state.connections[0]);
  closeTab("conn:c1");
  renameConnection("c1", "new name");
  reopenTab();
  expect(state.tabs[0].title).toBe("new name");
});

it("keeps the last six opened connections, the newest first and each one time", () => {
  const ids = ["a", "b", "c", "d", "e", "f", "g"];
  setState("connections", ids.map((id) => ({ id, name: id, type: "kafka", authType: "none" })));
  for (const id of [...ids, "c"]) openConnectionTab(state.connections.find((c) => c.id === id)!);
  expect(setting("recentConnections", [])).toEqual(["c", "g", "f", "e", "d", "b"]);
});

it("removes a removed connection from the recent connections", () => {
  setState("connections", ["a", "b"].map((id) => ({ id, name: id, type: "kafka", authType: "none" })));
  for (const conn of [...state.connections]) openConnectionTab(conn);
  removeConnection("b");
  expect(setting("recentConnections", [])).toEqual(["a"]);
});

it("ignores a damaged list of recent connections", () => {
  setState("connections", [{ id: "a", name: "a", type: "kafka", authType: "none" }]);
  setSetting("recentConnections", "a");
  expect(recentConnections()).toEqual([]);
  openConnectionTab(state.connections[0]);
  expect(recentConnections().map((c) => c.id)).toEqual(["a"]);
});
