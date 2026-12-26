import { beforeEach, expect, it, vi } from "vitest";
import type { Connection } from "./connections/types";
import { folderLabel, isPinned, pinnedFolders, togglePin } from "./pinnedFolders";
import { removeConnection, renameConnection, upsertConnection } from "./connections/changes";
import { clearRecentItems, recentConnections, recentItems } from "./recentItems";
import type { OpenTab } from "./openTab";
import { flushState, setSetting, setState, setting, state } from "./store";
import {
  activateTab, closeTab, discardTab, moveTab, navBack, navForward, openConnectionTab, openTab, reopenTab, setTabTitle,
} from "./tabs";
import { queryClient } from "./views/spark/query";

const saved = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@tauri-apps/plugin-store", () => ({ Store: { load: async () => ({ get: async () => null, set: async () => {}, save: saved }) } }));

beforeEach(() => { setState({ tabs: [], activeTab: null, backStack: [], forwardStack: [], settings: {} }); });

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

it("goes to a different tab with each step back after a tab between two visits of the same tab closes", () => {
  for (const key of ["a", "b"]) openTab({ key, kind: "file", title: key });
  activateTab("a");
  openTab({ key: "c", kind: "file", title: "c" });
  closeTab("b");
  navBack();
  expect(state.activeTab).toBe("a");
  expect(state.backStack).toEqual([]);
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

it("gives a reopened note the title of a rename that came after the close", () => {
  setState("connections", [{ id: "c1", name: "lab", type: "zeppelin", authType: "none" }]);
  openTab({ key: "note:c1:1", kind: "note", title: "Draft", connectionId: "c1", noteId: "1" });
  closeTab("note:c1:1");
  setTabTitle("note:c1:1", "Report");
  reopenTab();
  expect(state.tabs[0].title).toBe("Report");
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

it("removes the pinned folders of a removed connection only", () => {
  setState("connections", ["a", "b"].map((id) => ({ id, name: id, type: "hdfs", authType: "none" })));
  togglePin("a", "/raw");
  togglePin("b", "/logs");
  removeConnection("a");
  expect(setting("pinnedFolders", {})).toEqual({ b: ["/logs"] });
});

it.each([
  ["bucket", { type: "s3", s3: { bucket: "a", region: "r" } }, { s3: { bucket: "b", region: "r" } }],
  ["container", { type: "azure", azure: { container: "a" } }, { azure: { container: "b" } }],
  ["type", { type: "hdfs", url: "http://nn" }, { type: "sftp" }],
])("removes the pinned folders after a change of the %s, not after a change of the name or address", (_, saved, change) => {
  const conn = { id: "a", name: "a", authType: "none", ...saved } as Connection;
  setState("connections", [conn]);
  togglePin("a", "raw/");
  upsertConnection({ ...conn, name: "new", url: "http://other" });
  expect(pinnedFolders("a")).toEqual(["raw/"]);
  upsertConnection({ ...conn, ...change } as Connection);
  expect(pinnedFolders("a")).toEqual([]);
});

it.each([null, "a", ["/raw"], { a: "/raw" }, { a: null }, { a: [1, null] }])("ignores the damaged pinned folders %j", (saved) => {
  setSetting("pinnedFolders", saved);
  expect(pinnedFolders("a")).toEqual([]);
  togglePin("a", "/logs");
  expect(isPinned("a", "/logs")).toBe(true);
});

it("opens the tree entry of a connection only for its first pinned folder", () => {
  togglePin("a", "/raw");
  expect(setting("treeExpanded", {})).toEqual({ a: true });
  setSetting("treeExpanded", { a: false });
  togglePin("a", "/logs");
  expect(setting("treeExpanded", {})).toEqual({ a: false });
  expect(pinnedFolders("a")).toEqual(["/raw", "/logs"]);
});

it.each([["/a/b", "b"], ["a/b/", "b"], ["/", "/"]])("labels the folder %s as %s", (folder, label) => {
  expect(folderLabel(folder)).toBe(label);
});

it("moves a tab to an index in the limits and keeps the tab objects, the active tab and the history", () => {
  for (const key of ["a", "b", "c"]) openTab({ key, kind: "file", title: key });
  const [a, b, c] = state.tabs;
  moveTab("a", 1);
  expect(state.tabs.map((t) => t.key)).toEqual(["b", "a", "c"]);
  moveTab("a", 9);
  expect(state.tabs.map((t) => t.key)).toEqual(["b", "c", "a"]);
  moveTab("c", -1);
  expect(state.tabs[0]).toBe(c);
  expect(state.tabs[1]).toBe(b);
  expect(state.tabs[2]).toBe(a);
  expect(state.activeTab).toBe("c");
  expect(state.backStack).toEqual(["a", "b"]);
});

it("saves a move only when the order changes", async () => {
  for (const key of ["a", "b"]) openTab({ key, kind: "file", title: key });
  await flushState();
  saved.mockClear();
  moveTab("b", 5);
  moveTab("missing", 0);
  await flushState();
  expect(saved).not.toHaveBeenCalled();
  moveTab("b", 0);
  await flushState();
  expect(saved).toHaveBeenCalledOnce();
});

const fileTab = (name: string): OpenTab => ({ key: `file:/data/${name}`, kind: "file", title: name, filePath: `/data/${name}` });
const noteTab = (connectionId: string, noteId: string): OpenTab =>
  ({ key: `note:${connectionId}:${noteId}`, kind: "note", title: noteId, connectionType: "zeppelin", connectionId, noteId });
const zeppelin = (id: string): Connection => ({ id, name: id, type: "zeppelin", authType: "none" });
const recentTitles = () => recentItems().map((item) => item.title);

it("keeps the last eight opened notes and files, the newest first and each one time", () => {
  setState("connections", [zeppelin("z")]);
  openTab(noteTab("z", "n1"));
  for (const name of ["a", "b", "c", "d", "e", "f", "g", "h"]) openTab(fileTab(name));
  openTab({ key: "settings", kind: "settings", title: "Settings" });
  expect(recentTitles()).toEqual(["h", "g", "f", "e", "d", "c", "b", "a"]);
  openTab(fileTab("c"));
  openTab(noteTab("z", "n1"));
  expect(recentTitles()).toEqual(["n1", "c", "h", "g", "f", "e", "d", "b"]);
});

it("does not save the recent items again when nothing changes", async () => {
  openTab(fileTab("a"));
  await flushState();
  saved.mockClear();
  openTab(fileTab("a"));
  setTabTitle("file:/data/a", "a");
  discardTab("file:/data/other");
  await flushState();
  expect(saved).not.toHaveBeenCalled();
  clearRecentItems();
  expect(recentItems()).toEqual([]);
  await flushState();
  expect(saved).toHaveBeenCalledOnce();
  clearRecentItems();
  await flushState();
  expect(saved).toHaveBeenCalledOnce();
});

it("changes the title of a recent note, also when its tab is closed", () => {
  setState("connections", [zeppelin("z")]);
  openTab(noteTab("z", "n1"));
  closeTab("note:z:n1");
  setTabTitle("note:z:n1", "Report");
  expect(recentTitles()).toEqual(["Report"]);
});

it("removes a deleted note from the recent items, also when its tab is closed", () => {
  setState("connections", [zeppelin("z")]);
  openTab(noteTab("z", "n1"));
  openTab(noteTab("z", "n2"));
  closeTab("note:z:n1");
  discardTab("note:z:n1");
  expect(recentTitles()).toEqual(["n2"]);
});

it("removes the notes of a removed connection from the saved recent items", () => {
  setState("connections", [zeppelin("z"), zeppelin("y")]);
  for (const tab of [noteTab("z", "n1"), noteTab("y", "n2"), fileTab("a")]) openTab(tab);
  removeConnection("z");
  expect(setting<OpenTab[]>("recentItems", []).map((item) => item.title)).toEqual(["a", "n2"]);
});

it.each<[string, Partial<Connection>, string[]]>([
  ["another server", { url: "http://new" }, ["a", "n2"]],
  ["another SSH host", { tunnel: { sshHost: "new" } }, ["a", "n2"]],
  ["another name", { name: "new" }, ["a", "n2", "n1"]],
])("keeps the recent notes of a connection only for the same server: %s", (_case, change, titles) => {
  setState("connections", [zeppelin("z"), zeppelin("y")]);
  for (const tab of [noteTab("z", "n1"), noteTab("y", "n2"), fileTab("a")]) openTab(tab);
  upsertConnection({ ...zeppelin("z"), ...change });
  expect(recentTitles()).toEqual(titles);
});

it("hides the recent notes of a disabled connection until the connection is enabled again", () => {
  setState("connections", [{ ...zeppelin("z"), enabled: false }]);
  setSetting("recentItems", [noteTab("z", "n1"), fileTab("a")]);
  expect(recentTitles()).toEqual(["a"]);
  openTab(fileTab("b"));
  setState("connections", 0, "enabled", true);
  expect(recentTitles()).toEqual(["b", "n1", "a"]);
});

it.each<[string, unknown]>([
  ["a text", "a"],
  ["null", null],
  ["an object", { key: "file:/a" }],
  ["an empty item", [null]],
  ["a file without a path", [{ key: "file:/a", kind: "file", title: "a" }]],
  ["a file without a title", [{ key: "file:/a", kind: "file", filePath: "/a" }]],
  ["a note without an ID", [{ ...noteTab("z", "n1"), noteId: undefined }]],
  ["a note with a different key", [{ ...noteTab("z", "n1"), key: "note:z:n2" }]],
  ["a note without its connection", [noteTab("gone", "n1")]],
  ["a note of a connection with a different type", [noteTab("k", "n1")]],
  ["a different kind", [{ key: "settings", kind: "settings", title: "Settings" }]],
])("ignores damaged recent items: %s", (_, damaged) => {
  setState("connections", [zeppelin("z"), { id: "k", name: "k", type: "kafka", authType: "none" }]);
  setSetting("recentItems", damaged);
  expect(recentItems()).toEqual([]);
  openTab(fileTab("a"));
  expect(recentTitles()).toEqual(["a"]);
});

it("shows a recent item one time when the saved list has it two times", () => {
  setSetting("recentItems", [fileTab("a"), fileTab("a")]);
  expect(recentTitles()).toEqual(["a"]);
});

it("removes the cached data of a removed connection, and keeps the data of the others", () => {
  setState("connections", [
    { id: "gone", name: "gone", type: "kafka", authType: "none" }, { id: "kept", name: "kept", type: "kafka", authType: "none" },
  ]);
  for (const id of ["gone", "kept"]) queryClient.setQueryData([id, "kafka.topics", {}], []);
  removeConnection("gone");
  expect(queryClient.getQueryCache().getAll().map(({ queryKey }) => queryKey[0])).toEqual(["kept"]);
});
