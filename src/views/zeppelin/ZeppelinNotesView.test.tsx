// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { beforeEach, expect, it, vi } from "vitest";
import DialogHost from "../../components/DialogHost";
import type { MenuItem } from "../../components/PopupMenu";
import ToolWindow from "../../components/ToolWindow";
import { resolveDialog } from "../../dialogs";
import { headerActions } from "../../breadcrumb";
import type { Connection } from "../../connections/types";
import { setSetting, setState, state } from "../../store";
import { clearMessages, messages } from "../../status";
import { queryClient } from "../spark/query";
import ZeppelinNotesView from "./ZeppelinNotesView";

const call = vi.hoisted(() => vi.fn());
const copyText = vi.hoisted(() => vi.fn(async () => {}));
const menus = vi.hoisted(() => ({ items: [] as MenuItem[] }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: async () => "/tmp/daily.zpln" }));
vi.mock("../../contextmenu", () => ({
  copyText,
  openContextMenu: (event: Event, items: MenuItem[]) => { event.stopPropagation(); menus.items = items; },
  openMenuBelow: () => {},
}));
vi.mock("../../sidecar", () => ({ callSidecar: call }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(null) }));

const conn: Connection = { id: "z", name: "Zeppelin", type: "zeppelin", url: "http://z", authType: "none" };

beforeEach(() => {
  cleanup();
  resolveDialog(null);
  queryClient.clear();
  clearMessages();
  setState({ connections: [], tabs: [], activeTab: null });
  call.mockReset().mockImplementation(async (method: string) => (method === "zeppelin.note.create" ? "new-id"
    : [{ id: "1", path: "/sales/daily" }, { id: "2", path: "/ops/check" }]));
  render(() => <><ZeppelinNotesView conn={conn} tabKey="t" /><DialogHost /></>);
});

it("shows the name and the folder, filters by the full path, and opens the selected note with Enter", async () => {
  await screen.findByText("check");
  expect(screen.getByText("/ops")).toBeTruthy();
  fireEvent.input(screen.getByPlaceholderText("Filter notes"), { target: { value: "sales/da" } });
  await waitFor(() => expect(screen.queryByText("check")).toBeNull());
  fireEvent.click(screen.getByText("daily"));
  fireEvent.keyDown(document.querySelector("table")!, { key: "Enter" });
  expect(state.tabs.map((tab) => tab.noteId)).toEqual(["1"]);
});

it("reads the notes again with the button in the header", async () => {
  await screen.findByText("check");
  setState({ activeTab: "t" });
  render(() => <>{headerActions()}</>);
  fireEvent.click(screen.getByTitle("Refresh (⌘R)"));
  await waitFor(() => expect(call.mock.calls.filter(([method]) => method !== "zeppelin.note.create")).toHaveLength(2));
});

it("shows the search of declarations only on request", async () => {
  await screen.findByText("check");
  expect(screen.queryByText("Index 2 notes")).toBeNull();
  fireEvent.click(screen.getByText("Search declarations"));
  expect(screen.getByText("Index 2 notes")).toBeTruthy();
});

it("creates a note in a folder and opens it", async () => {
  fireEvent.click(await screen.findByText("New note"));
  const dialog = await screen.findByRole("alertdialog");
  fireEvent.input(dialog.querySelector("input")!, { target: { value: "sales/weekly" } });
  fireEvent.click([...dialog.querySelectorAll("button")].find((b) => b.textContent === "Create")!);
  await waitFor(() => expect(state.tabs.map((tab) => [tab.noteId, tab.title])).toEqual([["new-id", "weekly"]]));
  expect(call).toHaveBeenCalledWith("zeppelin.note.create", expect.objectContaining({ path: "/sales/weekly" }), "z");
});

it("asks for a name when the name of a new note is empty", async () => {
  fireEvent.click(await screen.findByText("New note"));
  const dialog = await screen.findByRole("alertdialog");
  fireEvent.input(dialog.querySelector("input")!, { target: { value: " / " } });
  fireEvent.click([...dialog.querySelectorAll("button")].find((b) => b.textContent === "Create")!);
  expect(screen.getByRole("alert").textContent).toBe("Enter a name for the note.");
});

function changingServer() {
  let notes = [{ id: "1", path: "/sales/daily" }, { id: "2", path: "ops/check" }];
  call.mockReset().mockImplementation(async (method: string, params: { path: string; noteId: string }) => {
    if (method === "zeppelin.notes") return notes;
    if (method === "zeppelin.note.rename") notes = notes.map((n) => (n.id === params.noteId ? { ...n, path: params.path } : n));
    if (method === "zeppelin.note.duplicate") {
      notes = [...notes, { id: "copy-id", path: params.path }];
      return "copy-id";
    }
    if (method === "zeppelin.note.delete") notes = notes.filter((n) => n.id !== params.noteId);
    return { removedValues: 0 };
  });
  queryClient.clear();
}

const inList = (name: string) => screen.queryByText(name, { selector: "td *, td" });
const inTree = (name: string) => screen.queryByText(name, { selector: ".tree-item .name" });
const choose = (row: HTMLElement, label: string) => {
  fireEvent.contextMenu(row);
  menus.items.find((item) => item.label === label)!.onClick!();
};
const answer = async (button: string, text?: string) => {
  const dialog = await screen.findByRole("alertdialog");
  if (text !== undefined) fireEvent.input(dialog.querySelector("input")!, { target: { value: text } });
  fireEvent.click([...dialog.querySelectorAll("button")].find((b) => b.textContent === button)!);
};

function renderList(withTree: boolean) {
  cleanup();
  changingServer();
  setState({ connections: [conn] });
  setSetting("treeExpanded", { z: true, "notes:z:sales": true, "notes:z:ops": true });
  render(() => <><ZeppelinNotesView conn={conn} tabKey="t" />{withTree && <ToolWindow />}<DialogHost /></>);
}

it("has the note commands and the saved tables in the menu of a row", async () => {
  fireEvent.contextMenu(await screen.findByText("daily"));
  expect(menus.items.map((item) => item.label)).toEqual(expect.arrayContaining([
    "Open", "Open in Browser", "Rename or Move…", "Copy Note Path", "Copy Note ID", "Save to Disk…",
    "Inspect Saved Tables on Disk", "Delete…",
  ]));
});

it("updates the list and the open tab after a rename and a delete while the tree is hidden", async () => {
  renderList(false);
  choose(await screen.findByText("daily"), "Open");
  choose(screen.getByText("daily"), "Rename or Move…");
  await answer("Rename", "/sales/weekly");
  await waitFor(() => expect(state.tabs.map((tab) => tab.title)).toEqual(["weekly"]));
  expect(call).toHaveBeenCalledWith("zeppelin.note.rename", expect.objectContaining({ noteId: "1", path: "/sales/weekly" }), "z");
  choose(await screen.findByText("weekly"), "Delete…");
  await answer("Delete");
  await waitFor(() => expect(screen.queryByText("weekly")).toBeNull());
  expect(call).toHaveBeenCalledWith("zeppelin.note.delete", expect.objectContaining({ noteId: "1" }), "z");
  expect(state.tabs).toEqual([]);
});

it("duplicates a note to a free path and opens the copy", async () => {
  renderList(false);
  choose(await screen.findByText("daily"), "Duplicate…");
  expect((await screen.findByRole("alertdialog")).querySelector("input")!.value).toBe("/sales/daily copy");
  await answer("Duplicate", "/ops/check");
  expect(screen.getByRole("alert").textContent).toBe("A note with this path exists.");
  await answer("Duplicate", "/sales/daily 2");
  await waitFor(() => expect(state.tabs.map((tab) => [tab.noteId, tab.title])).toEqual([["copy-id", "daily 2"]]));
  expect(call).toHaveBeenCalledWith("zeppelin.note.duplicate", expect.objectContaining({ noteId: "1", path: "/sales/daily 2" }), "z");
  expect(await screen.findByText("daily 2")).toBeTruthy();
});

it.each([["list", inList], ["tree", inTree]])("updates the list and the tree after a change in the %s", async (_place, find) => {
  renderList(true);
  await waitFor(() => { expect(inList("daily")).toBeTruthy(); expect(inTree("daily")).toBeTruthy(); });
  choose(find("daily")!, "Rename or Move…");
  await answer("Rename", "/sales/weekly");
  await waitFor(() => { expect(inList("weekly")).toBeTruthy(); expect(inTree("weekly")).toBeTruthy(); });
  choose(find("weekly")!, "Delete…");
  await answer("Delete");
  await waitFor(() => { expect(inList("weekly")).toBeNull(); expect(inTree("weekly")).toBeNull(); });
});

it("saves a note of the list to the disk", async () => {
  renderList(false);
  choose(await screen.findByText("daily"), "Save to Disk…");
  await waitFor(() => expect(messages().map((m) => m.text)).toEqual(["Saved the note to /tmp/daily.zpln"]));
  expect(call).toHaveBeenCalledWith("zeppelin.note.export", expect.objectContaining({ noteId: "1", dest: "/tmp/daily.zpln" }), "z");
});

it.each(["daily", "check"])("closes the rename dialog and sends nothing when the path of %s does not change", async (name) => {
  renderList(false);
  choose(await screen.findByText(name), "Rename or Move…");
  await answer("Rename");
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(call.mock.calls.map(([method]) => method)).toEqual(["zeppelin.notes"]);
});

it.each([["list", inList], ["tree", inTree]])("shows and copies a path with one slash at the start in the %s", async (_place, find) => {
  renderList(true);
  for (const [name, path] of [["daily", "/sales/daily"], ["check", "/ops/check"]]) {
    await waitFor(() => expect(find(name)).toBeTruthy());
    choose(find(name)!, "Copy Note Path");
    expect(copyText).toHaveBeenLastCalledWith(path);
    choose(find(name)!, "Copy Link");
    expect(copyText).toHaveBeenLastCalledWith(expect.stringMatching(/^http:\/\/[^/]+\/#\/notebook\/\w+$/));
    choose(find(name)!, "Rename or Move…");
    expect((await screen.findByRole("alertdialog")).querySelector("input")!.value).toBe(path);
    await answer("Cancel");
  }
});

it.each(["/", "/reports/"])("does not rename a note to a path without a name: %s", async (path) => {
  renderList(false);
  choose(await screen.findByText("daily"), "Rename or Move…");
  await answer("Rename", path);
  expect((await screen.findByRole("alert")).textContent).toBe("Enter a path that ends with the name of the note.");
  await answer("Cancel");
});

it.each([
  ["Rename or Move…", "zeppelin.note.rename", "/sales/weekly"],
  ["Duplicate…", "zeppelin.note.duplicate", "/sales/weekly"],
  ["Delete…", "zeppelin.note.delete", null],
])("reads the notes again after a failure of %s, because the server can have the change", async (label, method, path) => {
  fireEvent.contextMenu(await screen.findByText("daily"));
  const lists = () => call.mock.calls.filter(([name]) => name === "zeppelin.notes").length;
  const before = lists();
  const original = call.getMockImplementation()!;
  call.mockImplementation(async (name: string) => { if (name === method) throw new Error("timed out"); return original(name); });
  menus.items.find((item) => item.label === label)!.onClick!();
  await screen.findByRole("alertdialog");
  resolveDialog(path ?? true);
  await waitFor(() => expect(messages().at(-1)?.text).toBe("timed out"));
  await waitFor(() => expect(lists()).toBe(before + 1));
});
