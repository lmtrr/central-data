// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import type { MenuItem } from "./PopupMenu";
import type { Connection } from "../connections/types";
import { pinnedFolders, togglePin } from "../pinnedFolders";
import { addImported, renameConnection, removeConnection, upsertConnection } from "../connections/changes";
import { setSidebarModeRaw } from "../sidebar";
import { setSetting, setState, state } from "../store";
import { closeTab, reopenTab } from "../tabs";
import { onFolderRequest, pendingAppSelection } from "../viewRequests";
import { EDIT_CONNECTION_EVENT, OPEN_CONNECTION_MENU_EVENT } from "../addConnection";
import { resolveDialog } from "../dialogs";
import { dropTargetOf } from "../dragdrop";
import { messages, clearMessages } from "../status";
import { queryClient } from "../views/spark/query";
import { trackSave } from "../zeppelin/runningSaves";
import DialogHost from "./DialogHost";
import ToolWindow from "./ToolWindow";

const call = vi.hoisted(() => vi.fn());
const invoke = vi.hoisted(() => vi.fn());
const copyText = vi.hoisted(() => vi.fn(async () => {}));
const menus = vi.hoisted(() => ({ items: [] as MenuItem[] }));
vi.mock("../sidecar", () => ({ callSidecar: call }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: async () => "/tmp/first.zpln" }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("../contextmenu", () => ({
  copyText,
  openContextMenu: (event: Event, items: MenuItem[]) => { event.stopPropagation(); menus.items = items; },
  openMenuBelow: (_button: HTMLElement, items: MenuItem[]) => { menus.items = items; },
}));

const zeppelin = (id: string): Connection =>
  ({ id, name: id, type: "zeppelin", url: `http://${id}`, authType: "none", zeppelinAnonymous: true, enabled: true });

beforeEach(() => {
  cleanup();
  resolveDialog(null);
  clearMessages();
  queryClient.clear();
  invoke.mockReset().mockResolvedValue(null);
  call.mockReset();
  setState({ connections: [], groups: [], tabs: [], activeTab: null });
  setSetting("treeExpanded", {});
  setSetting("pinnedFolders", {});
});

const row = async (name: string) => (await screen.findByText(name, { selector: ".name" })).closest(".tree-item")!;
const choose = async (name: string, label: string) => {
  fireEvent.contextMenu(await row(name));
  menus.items.find((item) => item.label === label)!.onClick!();
};
const answer = async (text: string, button: string) => {
  const dialog = await screen.findByRole("alertdialog");
  const input = dialog.querySelector("input");
  if (input) fireEvent.input(input, { target: { value: text } });
  fireEvent.click([...dialog.querySelectorAll("button")].find((b) => b.textContent === button)!);
};

function zeppelinServer() {
  let notes = [{ id: "1", path: "/first" }];
  call.mockImplementation(async (method: string, params: { path: string; noteId: string }) => {
    if (method === "zeppelin.notes") return notes;
    if (method === "zeppelin.note.create") {
      notes = [...notes, { id: "2", path: params.path }];
      return "2";
    }
    if (method === "zeppelin.note.rename") notes = notes.map((n) => (n.id === params.noteId ? { ...n, path: params.path } : n));
    if (method === "zeppelin.note.delete") notes = notes.filter((n) => n.id !== params.noteId);
    return null;
  });
}

it("changes the title of an open note tab after a rename, and closes the tab after a delete", async () => {
  zeppelinServer();
  setState("connections", [zeppelin("lab")]);
  setSetting("treeExpanded", { lab: true });
  render(() => <><ToolWindow /><DialogHost /></>);
  fireEvent.click(await row("first"));
  expect(state.tabs.map((tab) => tab.title)).toEqual(["first"]);
  await choose("first", "Rename or Move…");
  await answer("/report", "Rename");
  await waitFor(() => expect(state.tabs.map((tab) => tab.title)).toEqual(["report"]));
  await choose("report", "Delete…");
  await answer("", "Delete");
  await waitFor(() => expect(state.tabs).toEqual([]));
});

it.each(["open", "closed"])("does not reopen the tab of a deleted note that was %s", async (tab) => {
  zeppelinServer();
  setState("connections", [zeppelin("lab")]);
  setSetting("treeExpanded", { lab: true });
  render(() => <><ToolWindow /><DialogHost /></>);
  fireEvent.click(await row("first"));
  if (tab === "closed") closeTab("note:lab:1");
  await choose("first", "Delete…");
  await answer("", "Delete");
  await waitFor(() => expect(screen.queryByText("first", { selector: ".name" })).toBeNull());
  reopenTab();
  expect(state.tabs).toEqual([]);
});

it("copies the brokers as the address of a Kafka connection", async () => {
  setState("connections", [kafka("queue", { kafka: { bootstrapServers: "b1:9092,b2:9092" } })]);
  render(() => <ToolWindow />);
  fireEvent.contextMenu(await row("queue"));
  const copy = menus.items.find((item) => item.label === "Copy")!;
  copy.submenu!.find((item) => item.label === "Address")!.onClick!();
  expect(copyText).toHaveBeenLastCalledWith("b1:9092,b2:9092");
});

it.each([
  ["lab", "New Note…", "Create", "Enter a name for the note."],
  ["first", "Rename or Move…", "Rename", "Enter a path that ends with the name of the note."],
])("refuses an empty text in the note dialog of %s", async (name, action, button, error) => {
  zeppelinServer();
  setState("connections", [zeppelin("lab")]);
  setSetting("treeExpanded", { lab: true });
  render(() => <><ToolWindow /><DialogHost /></>);
  await row("first");
  await choose(name, action);
  await answer(" ", button);
  expect(screen.getByRole("alert").textContent).toBe(error);
});

it("shows a note change at once after create, rename and delete", async () => {
  zeppelinServer();
  setState("connections", [zeppelin("lab")]);
  setSetting("treeExpanded", { lab: true });
  render(() => <><ToolWindow /><DialogHost /></>);
  await row("first");

  await choose("lab", "New Note…");
  await answer("second", "Create");
  await row("second");

  await choose("second", "Rename or Move…");
  await answer("/third", "Rename");
  await row("third");
  expect(screen.queryByText("second", { selector: ".name" })).toBeNull();

  await choose("third", "Delete…");
  await answer("", "Delete");
  await waitFor(() => expect(screen.queryByText("third", { selector: ".name" })).toBeNull());
});

it.each([
  [0, "Saved the note to /tmp/first.zpln"],
  [1, "Saved the note to /tmp/first.zpln. The file does not have 1 form value, because it can be a password."],
  [2, "Saved the note to /tmp/first.zpln. The file does not have 2 form values, because they can be passwords."],
])("tells the user when a saved note does not have %i form values", async (removedValues, message) => {
  call.mockImplementation(async (method: string) =>
    (method === "zeppelin.notes" ? [{ id: "1", path: "/first" }] : { bytes: 1, removedValues }));
  setState("connections", [zeppelin("lab")]);
  setSetting("treeExpanded", { lab: true });
  render(() => <ToolWindow />);
  await choose("first", "Save to Disk…");
  await waitFor(() => expect(messages().map((m) => m.text)).toEqual([message]));
});

it("opens a note folder only for its own connection", async () => {
  call.mockImplementation(async (method: string) => (method === "zeppelin.notes" ? [{ id: "1", path: "/team/report" }] : null));
  setState("connections", [zeppelin("lab"), zeppelin("prod")]);
  setSetting("treeExpanded", { lab: true, prod: true });
  render(() => <ToolWindow />);
  await waitFor(() => expect(screen.getAllByText("team")).toHaveLength(2));
  fireEvent.click(screen.getAllByText("team")[0].closest(".tree-item")!);
  expect(screen.getAllByText("report")).toHaveLength(1);
});

const dialogButton = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>(".conn-form button")].find((b) => b.textContent === label)!;
const field = (label: string) =>
  [...document.querySelectorAll(".conn-form .cf-row")].find((r) => r.querySelector(".cf-label")?.textContent === label)!.querySelector("input")!;

it("reads the data of a connection again after its URL changes", async () => {
  call.mockResolvedValue({ spark: "4.0" });
  setState("connections", [{ id: "s", name: "history", type: "spark-history", url: "http://old", authType: "none", enabled: true }]);
  const key = ["s", "spark.applications", {}];
  queryClient.setQueryData(key, [{ id: "app-of-the-old-server" }]);
  render(() => <ToolWindow />);
  await choose("history", "Edit Connection…");
  fireEvent.input(field("URL"), { target: { value: "http://new" } });
  fireEvent.click(dialogButton("Save"));
  await waitFor(() => expect(state.connections[0].url).toBe("http://new"));
  await waitFor(() => expect(queryClient.getQueryData(key)).toBeUndefined());
});

it("does not show the notes of the old server after the URL of a connection changes", async () => {
  zeppelinServer();
  setState("connections", [zeppelin("lab")]);
  setSetting("treeExpanded", { lab: true });
  render(() => <ToolWindow />);
  await row("first");
  call.mockImplementation(() => new Promise(() => {}));
  await choose("lab", "Edit Connection…");
  fireEvent.input(field("URL"), { target: { value: "http://new" } });
  fireEvent.click(dialogButton("Save"));
  await waitFor(() => expect(state.connections[0].url).toBe("http://new"));
  expect(screen.queryByText("first", { selector: ".name" })).toBeNull();
  await screen.findByText("Loading…");
});

it("does not show the notes of a removed connection for an import with the same ID", async () => {
  zeppelinServer();
  setState("connections", [zeppelin("lab")]);
  setSetting("treeExpanded", { lab: true });
  render(() => <ToolWindow />);
  await row("first");
  removeConnection("lab");
  call.mockResolvedValue([{ id: "9", path: "/other" }]);
  addImported({ connections: [zeppelin("lab")], groups: [] });
  expect(screen.queryByText("first", { selector: ".name" })).toBeNull();
  await row("other");
});

it("reports a password that the keychain does not save", async () => {
  call.mockResolvedValue({ spark: "4.0" });
  invoke.mockImplementation(async (command: string) => {
    if (command === "secrets_set") throw new Error("keychain is locked");
    return null;
  });
  setState("connections", [{ id: "s", name: "history", type: "spark-history", url: "http://old", authType: "basic", username: "u", enabled: true }]);
  render(() => <ToolWindow />);
  await choose("history", "Edit Connection…");
  fireEvent.input(field("Password"), { target: { value: "typed" } });
  fireEvent.click(dialogButton("Save"));
  await waitFor(() => expect(messages().some((m) => m.text.includes("keychain is locked"))).toBe(true));
});

it("tells the user when the password of a removed connection stays in the keychain", async () => {
  setState({ connections: [{ ...zeppelin("prod"), zeppelinAnonymous: false }, zeppelin("open")] });
  invoke.mockImplementation(async (command: string) => { if (command === "secret_delete") throw new Error("keychain is locked"); });
  render(() => <><ToolWindow /><DialogHost /></>);
  await choose("open", "Remove…");
  await answer("", "Remove");
  await waitFor(() => expect(state.connections).toHaveLength(1));
  expect(messages().some((m) => m.text.includes("keychain is locked"))).toBe(false);
  await choose("prod", "Remove…");
  await answer("", "Remove");
  await waitFor(() => expect(messages().some((m) => m.text.includes("keychain is locked"))).toBe(true));
  expect(state.connections).toHaveLength(0);
});

it("deletes a password again at the removal when the dialog could not delete it", async () => {
  let locked = true;
  const deleted: string[] = [];
  invoke.mockImplementation(async (command: string, args: { connectionId: string }) => {
    if (command !== "secret_delete") return null;
    if (locked) throw new Error("keychain is locked");
    deleted.push(args.connectionId);
    return null;
  });
  setState("connections", [{ id: "s", name: "history", type: "spark-history", url: "http://old", authType: "basic", username: "u", enabled: true }]);
  render(() => <><ToolWindow /><DialogHost /></>);
  await choose("history", "Edit Connection…");
  fireEvent.click(screen.getByLabelText("Enable HTTP basic authentication"));
  fireEvent.click(dialogButton("Save"));
  await waitFor(() => expect(messages().some((m) => m.text.includes("keychain is locked"))).toBe(true));
  locked = false;
  await choose("history", "Remove…");
  await answer("", "Remove");
  await waitFor(() => expect(deleted).toContain("s"));
});

it("keeps a rename that comes while the keychain deletes the password", async () => {
  let finish = () => {};
  invoke.mockImplementation((command: string) =>
    (command === "secret_delete" ? new Promise<void>((resolve) => { finish = resolve; }) : Promise.resolve(null)));
  setState("connections", [{ id: "s", name: "history", type: "spark-history", url: "http://old", authType: "basic", username: "u", enabled: true }]);
  render(() => <><ToolWindow /><DialogHost /></>);
  await choose("history", "Edit Connection…");
  fireEvent.click(screen.getByLabelText("Enable HTTP basic authentication"));
  fireEvent.click(dialogButton("Save"));
  await waitFor(() => expect(state.connections[0].secretsLeft).toBe(true));
  renameConnection("s", "new name");
  finish();
  await waitFor(() => expect(state.connections[0].secretsLeft).toBeFalsy());
  expect(state.connections[0].name).toBe("new name");
});

it("opens the connection menu below the button that a key press starts", () => {
  render(() => <ToolWindow />);
  const button = screen.getByText("Add connection", { selector: "button" });
  button.getBoundingClientRect = () => new DOMRect(120, 200, 80, 16);
  fireEvent.click(button);
  expect(document.querySelector<HTMLElement>(".add-conn-menu")!.style.left).toBe("120px");
});

it("loads the applications again with the keyboard", async () => {
  call.mockRejectedValue(new Error("server is down"));
  setState("connections", [{ id: "s", name: "history", type: "spark-history", url: "http://h", authType: "none", enabled: true }]);
  setSetting("treeExpanded", { s: true });
  render(() => <ToolWindow />);
  const retry = await screen.findByRole("button", { name: "Retry" }, { timeout: 4000 });
  expect(fireEvent.keyDown(retry, { key: "Enter" })).toBe(true);
});

it("gives the focus from the form of the add menu back to the button", async () => {
  render(() => <ToolWindow />);
  const button = screen.getByText("Add connection", { selector: "button" });
  button.focus();
  fireEvent.click(button);
  fireEvent.click(screen.getByText("Flink", { selector: ".add-conn-label" }));
  await waitFor(() => expect(document.activeElement?.closest('[role="dialog"]')).toBeTruthy());
  fireEvent.click(screen.getByText("Cancel"));
  expect(document.activeElement).toBe(button);
});

it("fills the known settings of an S3 provider that the user picks in the menu", () => {
  render(() => <ToolWindow />);
  fireEvent.click(screen.getByText("Add connection", { selector: "button" }));
  fireEvent.click(screen.getByText("Google Cloud Storage", { selector: ".add-conn-label" }));
  screen.getByText("New Google Cloud Storage connection");
  expect(field("Endpoint").value).toBe("https://storage.googleapis.com");
  expect(field("Region").value).toBe("auto");
});

it("accepts dropped files on the connections that can store them", async () => {
  const s3 = { ...zeppelin("store"), type: "s3" } as Connection;
  const azure = { ...zeppelin("blobs"), type: "azure" } as Connection;
  const kafka = { ...zeppelin("queue"), type: "kafka" } as Connection;
  const sftp = { ...zeppelin("server"), type: "sftp" } as Connection;
  const local = { ...zeppelin("mac"), type: "local" } as Connection;
  setState("connections", [s3, azure, kafka, sftp, local]);
  render(() => <ToolWindow />);
  expect(dropTargetOf(await row("store"))).toEqual({ kind: "s3", connId: "store", path: "" });
  expect(dropTargetOf(await row("blobs"))).toEqual({ kind: "azure", connId: "blobs", path: "" });
  expect(dropTargetOf(await row("queue"))).toBeNull();
  // The home folder is not known here.
  expect(dropTargetOf(await row("server"))).toBeNull();
  // The app does not change local files.
  expect(dropTargetOf(await row("mac"))).toBeNull();
});

it("tests only the connection that the user saved", async () => {
  call.mockImplementation(async (method: string) => (method === "zeppelin.notes" ? [] : { version: "0.12.0" }));
  setState("connections", [zeppelin("lab"), zeppelin("prod")]);
  render(() => <ToolWindow />);
  await choose("lab", "Edit Connection…");
  fireEvent.click(dialogButton("Save"));
  const tested = () => call.mock.calls.filter(([m]) => m !== "zeppelin.notes").map(([, , id]) => id);
  await waitFor(() => expect(tested()).toContain("lab"));
  expect(tested()).not.toContain("prod");
});

it("asks a server for the content of the tree only when its connection is enabled", async () => {
  call.mockImplementation(async (method: string) => (method === "zeppelin.notes" ? [{ id: "1", path: "/first" }] : []));
  const spark = { ...zeppelin("history"), type: "spark-history" } as Connection;
  setState("connections", [{ ...spark, enabled: false }, { ...zeppelin("lab"), enabled: false }]);
  setSetting("treeExpanded", { history: true, lab: true });
  render(() => <ToolWindow />);
  await row("history");
  expect(call).not.toHaveBeenCalled();
  await choose("lab", "Enable Connection");
  await row("first");
});

it("opens the tunnel of an S3 connection to its endpoint and shows the SSH host", async () => {
  setState("connections", [{
    id: "store", name: "store", type: "s3", authType: "none", enabled: true, tunnel: { sshHost: "jump" },
    s3: { region: "us-east-1", bucket: "logs", endpoint: "http://minio:9000" },
  }]);
  render(() => <ToolWindow />);
  fireEvent.click(await row("store"));
  await screen.findByTitle("via SSH jump");
  expect(invoke).toHaveBeenCalledWith("tunnel_open", { connectionId: "store", sshHost: "jump", remoteHost: "minio", remotePort: 9000 });
});

it("reads the notes only of connections that show them, and one time", async () => {
  call.mockRejectedValue(new Error("server is down"));
  const read = () => call.mock.calls.filter(([m]) => m === "zeppelin.notes").map(([, , id]) => id);
  setSidebarModeRaw("connections");
  setSetting("treeExpanded", { lab: true });
  setState("connections", [zeppelin("lab"), zeppelin("closed")]);
  render(() => <ToolWindow />);
  await waitFor(() => expect(messages()).toHaveLength(1));
  addImported({ connections: [zeppelin("prod"), { ...zeppelin("off"), enabled: false }], groups: [] });
  renameConnection("prod", "new name");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(new Set(read())).toEqual(new Set(["lab"]));

  call.mockClear();
  setSidebarModeRaw("notebooks");
  await waitFor(() => expect(read()).toHaveLength(3));
  expect(read().sort()).toEqual(["closed", "lab", "prod"]);
  setSidebarModeRaw("connections");
});

const kafka = (id: string, more: Partial<Connection> = {}): Connection =>
  ({ id, name: id, type: "kafka", authType: "none", enabled: true, ...more });
const tabKeys = () => state.tabs.map((tab) => tab.key);
const rowNames = () => [...document.querySelectorAll(".tree-item .name")].map((name) => name.textContent);

it("opens a connection with one click, and a double click opens it one time", async () => {
  setState("connections", [kafka("queue", { type: "s3", tunnel: { sshHost: "jump" }, s3: { region: "r", bucket: "b", endpoint: "http://minio:9000" } }),
    kafka("off", { enabled: false })]);
  render(() => <ToolWindow />);
  const queue = await row("queue") as HTMLElement;
  queue.focus();
  fireEvent.click(queue, { detail: 1 });
  fireEvent.click(queue, { detail: 2 });
  fireEvent.dblClick(queue);
  expect(state.activeTab).toBe("conn:queue");
  expect(invoke.mock.calls.filter(([command]) => command === "tunnel_open")).toHaveLength(1);
  expect(queue.getAttribute("aria-selected")).toBe("true");

  fireEvent.click(await row("off"));
  expect(state.activeTab).toBe("conn:off");
  fireEvent.click(queue);
  expect(state.activeTab).toBe("conn:queue");
  expect(tabKeys()).toEqual(["conn:queue", "conn:off"]);
});

it("does not open a connection with a click on its chevron or in its name field", async () => {
  call.mockResolvedValue([]);
  setState("connections", [zeppelin("lab")]);
  render(() => <ToolWindow />);
  const lab = await row("lab");
  fireEvent.click(lab.querySelector(".tree-chev")!);
  expect(lab.getAttribute("aria-expanded")).toBe("true");
  fireEvent.keyDown(lab, { key: "Enter" });
  fireEvent.click(lab.querySelector("input")!);
  // A text selection that ends outside the field gives a click on the row.
  fireEvent.click(lab);
  expect(tabKeys()).toEqual([]);
});

it.each([
  ["a drop", () => {}],
  ["a canceled drag", () => fireEvent.keyDown(window, { key: "Escape" })],
])("does not open a connection with the click at the end of %s", async (_, beforeRelease) => {
  document.elementFromPoint = () => null;
  setState("connections", [kafka("queue")]);
  render(() => <ToolWindow />);
  const queue = await row("queue");
  fireEvent.mouseDown(queue, { button: 0, clientX: 0, clientY: 0 });
  fireEvent.mouseMove(window, { clientX: 50, clientY: 50, buttons: 1 });
  beforeRelease();
  fireEvent.mouseUp(window);
  fireEvent.click(queue);
  expect(tabKeys()).toEqual([]);
});

it("ends the drag of a row when the button is up, because a release above an HTML output sends no event to the page", async () => {
  document.elementFromPoint = () => null;
  setState("connections", [kafka("queue")]);
  const { container } = render(() => <ToolWindow />);
  const queue = await row("queue");
  fireEvent.mouseDown(queue, { button: 0, clientX: 0, clientY: 0 });
  fireEvent.mouseMove(window, { clientX: 50, clientY: 50, buttons: 1 });
  const ghost = () => container.ownerDocument.querySelector(".drag-ghost");
  expect(ghost()).toBeTruthy();
  fireEvent.mouseMove(window, { clientX: 60, clientY: 60, buttons: 0 });
  expect(ghost()).toBeNull();
});

it("moves only the focus with the arrow keys, and opens with Command+O", async () => {
  setState("connections", [kafka("first"), kafka("second")]);
  // An entry of an older version for a connection without content.
  setSetting("treeExpanded", { first: true });
  render(() => <ToolWindow />);
  const first = await row("first") as HTMLElement;
  first.focus();
  fireEvent.keyDown(first, { key: "ArrowRight" });
  expect(document.activeElement).toBe(await row("second"));
  expect(tabKeys()).toEqual([]);
  fireEvent.keyDown(await row("second"), { key: "o", metaKey: true });
  expect(tabKeys()).toEqual(["conn:second"]);
});

it("shows no chevron and no content for a connection without children", async () => {
  setState("connections", [kafka("queue")]);
  setSetting("treeExpanded", { queue: true });
  render(() => <ToolWindow />);
  const queue = await row("queue");
  expect(queue.hasAttribute("aria-expanded")).toBe(false);
  expect(queue.querySelector(".tree-chev")!.childElementCount).toBe(0);
  expect(rowNames()).toEqual(["queue"]);
});

it("opens a Spark application with one click", async () => {
  call.mockResolvedValue([{ id: "app-1", name: "daily job", attempts: [] }]);
  setState("connections", [{ ...zeppelin("history"), type: "spark-history" }]);
  setSetting("treeExpanded", { history: true });
  render(() => <ToolWindow />);
  fireEvent.click(await row("daily job"));
  expect(state.activeTab).toBe("conn:history");
  expect(pendingAppSelection("history")).toBe("app-1");
});

it("shows a group open until the user closes it with one click", async () => {
  setState({ groups: [{ id: "g", name: "team" }], connections: [kafka("queue", { groupId: "g" })] });
  render(() => <ToolWindow />);
  const team = await row("team");
  expect(rowNames()).toEqual(["team", "queue"]);
  fireEvent.click(team, { detail: 1 });
  fireEvent.click(team, { detail: 2 });
  expect(rowNames()).toEqual(["team"]);
  fireEvent.click(team);
  expect(rowNames()).toEqual(["team", "queue"]);
});

it("is a tree for a screen reader only while it has rows", () => {
  setState({ groups: [], connections: [] });
  render(() => <ToolWindow />);
  expect(screen.queryByRole("tree")).toBeNull();
  setState({ connections: [kafka("queue")] });
  expect(screen.getByRole("tree", { name: "Connections" })).toBeTruthy();
  fireEvent.input(screen.getByLabelText("Filter connections"), { target: { value: "no such name" } });
  expect(screen.queryByRole("tree")).toBeNull();
});

it("collapses and expands all groups from the menu of the tree", async () => {
  setState({ groups: [{ id: "g", name: "team" }], connections: [kafka("queue", { groupId: "g" })] });
  render(() => <ToolWindow />);
  const chooseInTree = (label: string) => {
    fireEvent.contextMenu(screen.getByRole("tree"));
    menus.items.find((item) => item.label === label)!.onClick!();
  };
  chooseInTree("Collapse All");
  expect(rowNames()).toEqual(["team"]);
  chooseInTree("Expand All");
  expect(rowNames()).toEqual(["team", "queue"]);
});

it("marks the row of the active tab", async () => {
  zeppelinServer();
  setState("connections", [zeppelin("lab"), kafka("queue")]);
  setSetting("treeExpanded", { lab: true });
  render(() => <ToolWindow />);
  const current = () => [...document.querySelectorAll('[aria-current="page"] .name')].map((name) => name.textContent);
  await row("first");
  expect(current()).toEqual([]);
  setState("activeTab", "conn:queue");
  expect(current()).toEqual(["queue"]);
  setState("activeTab", "note:lab:1");
  expect(current()).toEqual(["first"]);
});

it.each(["connections", "notebooks"] as const)("shows the state of the note list in the %s panel", async (mode) => {
  let finish = (_notes: unknown[]) => {};
  call.mockRejectedValue(new Error("server is down"));
  setState("connections", [zeppelin("lab")]);
  setSetting("treeExpanded", { lab: true });
  setSidebarModeRaw(mode);
  onTestFinished(() => { setSidebarModeRaw("connections"); });
  render(() => <ToolWindow />);
  await row("Loading…");
  // The query tries a second time after one second.
  await screen.findByText("Failed to load notes", undefined, { timeout: 4000 });
  call.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await row("Loading…");
  finish([]);
  await row("No notes");
  expect(screen.queryByText("Loading…")).toBeNull();
});

it("filters the connections, and Escape or the button clears the filter", async () => {
  setState({ groups: [{ id: "g", name: "team" }], connections: [kafka("queue"), kafka("store")] });
  render(() => <ToolWindow />);
  const input = screen.getByPlaceholderText<HTMLInputElement>("Filter connections");
  const type = (value: string) => fireEvent.input(input, { target: { value } });
  expect(screen.queryByRole("button", { name: "Clear filter" })).toBeNull();
  type("sto");
  expect(rowNames()).toEqual(["store"]);
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(document.activeElement).toBe(await row("store"));

  type("nothing");
  expect(rowNames()).toEqual([]);
  screen.getByText("No connections match");
  fireEvent.keyDown(input, { key: "Escape" });
  expect(input.value).toBe("");
  expect(rowNames()).toEqual(["team", "queue", "store"]);

  type("sto");
  fireEvent.click(screen.getByRole("button", { name: "Clear filter" }));
  expect(input.value).toBe("");
  expect(document.activeElement).toBe(input);
});

it("keeps a group open after the filter when the user clicks it during the filter", async () => {
  setState({ groups: [{ id: "g", name: "team" }], connections: [kafka("queue", { groupId: "g" })] });
  render(() => <ToolWindow />);
  const input = screen.getByPlaceholderText("Filter connections");
  fireEvent.input(input, { target: { value: "queue" } });
  fireEvent.click(await row("team"));
  fireEvent.keyDown(input, { key: "Escape" });
  expect(rowNames()).toEqual(["team", "queue"]);
});

it("shows the type and the URL of a connection in its tooltip, without a login or a token", async () => {
  setState("connections", [{ ...zeppelin("lab"), url: "https://ann:pass@lab.example:8080/z?token=abc", username: "ann" }]);
  render(() => <ToolWindow />);
  expect((await row("lab")).getAttribute("title")).toBe("lab\nZeppelin\nhttps://lab.example:8080/z");
});

const requestConnection = (menuId?: string) =>
  window.dispatchEvent(new CustomEvent(OPEN_CONNECTION_MENU_EVENT, { detail: { menuId } }));

it("edits the requested connection, but keeps an open dialog", () => {
  const connections = ["first", "second"].map((id): Connection => ({ id, name: id, type: "yarn", url: `http://${id}:8088`, authType: "none" }));
  setState("connections", connections);
  render(() => <ToolWindow />);
  const request = (id: string) => window.dispatchEvent(new CustomEvent(EDIT_CONNECTION_EVENT, { detail: id }));
  request("second");
  expect(screen.getByDisplayValue("second")).toBeTruthy();
  request("first");
  expect(screen.queryByDisplayValue("first")).toBeNull();
});

it("opens the dialog of the requested type at the top level, or the menu without a type", async () => {
  setState("groups", [{ id: "g", name: "team" }]);
  render(() => <ToolWindow />);
  requestConnection();
  expect(document.querySelector(".add-conn-menu")).not.toBeNull();
  fireEvent.mouseDown(document.body);
  expect(document.querySelector(".add-conn-menu")).toBeNull();

  await choose("team", "New Connection…");
  fireEvent.mouseDown(document.body);
  requestConnection("local");
  expect(document.querySelector(".add-conn-menu")).toBeNull();
  screen.getByText("New Local connection");
  requestConnection("kafka");
  screen.getByText("New Local connection");
  fireEvent.input(field("Name"), { target: { value: "mac" } });
  fireEvent.click(dialogButton("Save"));
  await waitFor(() => expect(state.connections.map((c) => c.name)).toEqual(["mac"]));
  expect(state.connections[0].groupId).toBeUndefined();
});

it("only ends the rename with a press on a different part of the same row", async () => {
  setState({ groups: [{ id: "g", name: "team" }], connections: [kafka("queue")] });
  render(() => <ToolWindow />);
  const press = (target: Element) => {
    fireEvent.mouseDown(target, { button: 0 });
    const input = document.querySelector(".tree-rename");
    if (input) fireEvent.blur(input);
    fireEvent.mouseUp(target);
    fireEvent.click(target);
  };
  for (const name of ["queue", "team"]) {
    fireEvent.keyDown(await row(name), { key: "Enter" });
    fireEvent.input(document.querySelector(".tree-rename")!, { target: { value: `${name} 2` } });
    press(document.querySelector(".tree-rename")!.closest(".tree-item")!.querySelector(".tree-ic")!);
  }
  expect(rowNames()).toEqual(["team 2", "queue 2"]);
  expect(tabKeys()).toEqual([]);
  const team = await row("team 2");
  expect(team.getAttribute("aria-expanded")).toBe("true");

  press(team);
  press(await row("queue 2"));
  expect(team.getAttribute("aria-expanded")).toBe("false");
  expect(tabKeys()).toEqual(["conn:queue"]);
});

it("loads the notes when an open connection becomes enabled outside the tree, but not for a new connection", async () => {
  zeppelinServer();
  setState("connections", [{ ...zeppelin("lab"), enabled: false }]);
  setSetting("treeExpanded", { lab: true, fresh: true });
  render(() => <ToolWindow />);
  await row("lab");
  upsertConnection(zeppelin("fresh"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(call).not.toHaveBeenCalled();
  upsertConnection(zeppelin("lab"));
  await row("first");
  expect(call.mock.calls.map(([method, , id]) => [method, id])).toEqual([["zeppelin.notes", "lab"]]);
});

it("moves the focus from a group to its parent with the left arrow during a filter", async () => {
  setState({
    groups: [{ id: "p", name: "parent" }, { id: "c", name: "child", parentId: "p" }],
    connections: [kafka("queue", { groupId: "c" })],
  });
  render(() => <ToolWindow />);
  fireEvent.input(screen.getByPlaceholderText("Filter connections"), { target: { value: "queue" } });
  const child = await row("child") as HTMLElement;
  child.focus();
  fireEvent.keyDown(child, { key: "ArrowLeft" });
  expect(document.activeElement).toBe(await row("parent"));
});

function openNotebooks(...ids: string[]) {
  setState("connections", ids.map(zeppelin));
  setSidebarModeRaw("notebooks");
  onTestFinished(() => { setSidebarModeRaw("connections"); });
  render(() => <><ToolWindow /><DialogHost /></>);
}

it("filters the notes by their full path and shows the folders of the matches open", async () => {
  call.mockResolvedValue([{ id: "1", path: "/team/report" }, { id: "2", path: "/scratch" }]);
  openNotebooks("lab");
  await row("team");
  const input = screen.getByPlaceholderText<HTMLInputElement>("Filter notes");
  const type = (value: string) => fireEvent.input(input, { target: { value } });
  type("TEAM/rep");
  expect(rowNames()).toEqual(["lab", "team", "report"]);
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(document.activeElement).toBe(await row("lab"));
  type("nothing");
  expect(rowNames()).toEqual([]);
  screen.getByText("No notes match");
  fireEvent.keyDown(input, { key: "Escape" });
  expect(rowNames()).toEqual(["lab", "team", "scratch"]);
});

it("collapses the notes of a connection with a click on its heading", async () => {
  call.mockResolvedValue([{ id: "1", path: "/first" }]);
  openNotebooks("lab", "prod");
  await waitFor(() => expect(rowNames()).toEqual(["lab", "first", "prod", "first"]));
  fireEvent.click(await row("lab"));
  expect(rowNames()).toEqual(["lab", "prod", "first"]);
});

it("creates a note from the header, and asks for the connection only when there are more", async () => {
  zeppelinServer();
  openNotebooks("lab");
  await row("first");
  fireEvent.click(screen.getByTitle("New note"));
  await answer("second", "Create");
  await row("second");

  setState("connections", [zeppelin("lab"), zeppelin("prod")]);
  fireEvent.click(screen.getByTitle("New note"));
  expect(menus.items.map((item) => item.label)).toEqual(["lab", "prod"]);
  menus.items[1].onClick!();
  await answer("third", "Create");
  await waitFor(() => expect(call).toHaveBeenCalledWith("zeppelin.note.create", expect.objectContaining({ path: "/third" }), "prod"));
});

it("opens a new note, and accepts a slash before its name", async () => {
  zeppelinServer();
  openNotebooks("lab");
  await row("first");
  fireEvent.click(screen.getByTitle("New note"));
  await answer("/sales/daily", "Create");
  await waitFor(() => expect(state.tabs.map((tab) => tab.title)).toEqual(["daily"]));
  expect(call).toHaveBeenCalledWith("zeppelin.note.create", expect.objectContaining({ path: "/sales/daily" }), "lab");
});

it("shows a new note also when a slow refresh with the old list still runs", async () => {
  zeppelinServer();
  openNotebooks("lab");
  await row("first");
  const server = call.getMockImplementation()!;
  let sendOldList!: (notes: object[]) => void;
  const oldList = new Promise((resolve) => { sendOldList = resolve; });
  call.mockImplementationOnce(() => oldList);
  fireEvent.click(screen.getByTitle("Refresh"));
  await waitFor(() => expect(call.mock.calls.filter(([method]) => method === "zeppelin.notes")).toHaveLength(2));
  call.mockImplementation(server);
  fireEvent.click(screen.getByTitle("New note"));
  await answer("second", "Create");
  await waitFor(() => expect(call.mock.calls.some(([method]) => method === "zeppelin.note.create")).toBe(true));
  await new Promise((resolve) => setTimeout(resolve, 0));
  sendOldList([{ id: "1", path: "/first" }]);
  await row("second");
  expect(messages()).toEqual([]);
});

it("reads the notes again with the refresh button of the header", async () => {
  call.mockResolvedValue([{ id: "1", path: "/first" }]);
  openNotebooks("lab");
  await row("first");
  call.mockResolvedValue([{ id: "2", path: "/new" }]);
  fireEvent.click(screen.getByTitle("Refresh"));
  await row("new");
});

it("removes the failure sign of a connection when a view gets an answer from its server", async () => {
  setState("connections", [zeppelin("lab")]);
  render(() => <ToolWindow />);
  call.mockRejectedValue(new Error("Connection refused"));
  await choose("lab", "Test Connection");
  await waitFor(() => expect(document.querySelector(".status-dot.err")).toBeTruthy());
  await queryClient.query({ queryKey: ["other", "zeppelin.jobs"], queryFn: async () => [] });
  expect(document.querySelector(".status-dot.err")).toBeTruthy();
  await queryClient.query({ queryKey: ["lab", "zeppelin.jobs"], queryFn: async () => [] });
  await waitFor(() => expect(document.querySelector(".status-dot.err")).toBeNull());
});

const pinnedStore = (enabled = true): Connection => ({
  id: "store", name: "store", type: "s3", authType: "none", enabled, tunnel: { sshHost: "jump" },
  s3: { region: "us-east-1", bucket: "logs", endpoint: "http://minio:9000" },
});

it("shows a pinned folder below its connection, opens it through the tunnel and unpins it", async () => {
  setState("connections", [pinnedStore()]);
  const opened: string[] = [];
  render(() => { onFolderRequest("store", (folder) => opened.push(folder)); return <ToolWindow />; });
  expect((await row("store")).hasAttribute("aria-expanded")).toBe(false);

  togglePin("store", "data/2024/");
  const pin = await row("2024");
  expect(pin.getAttribute("title")).toBe("data/2024/");
  expect(dropTargetOf(pin)).toBeNull();
  expect((await row("store")).getAttribute("aria-expanded")).toBe("true");

  fireEvent.click(pin);
  expect(opened).toEqual(["data/2024/"]);
  expect(state.activeTab).toBe("conn:store");
  expect(invoke).toHaveBeenCalledWith("tunnel_open", { connectionId: "store", sshHost: "jump", remoteHost: "minio", remotePort: 9000 });

  await choose("2024", "Unpin Folder");
  expect(pinnedFolders("store")).toEqual([]);
  expect(screen.queryByText("2024", { selector: ".name" })).toBeNull();
  expect((await row("store")).hasAttribute("aria-expanded")).toBe(false);
});

it("moves with the arrow keys between a connection and its pinned folder", async () => {
  setState("connections", [pinnedStore()]);
  togglePin("store", "data/");
  render(() => <ToolWindow />);
  const store = await row("store") as HTMLElement;
  store.focus();
  fireEvent.keyDown(store, { key: "ArrowRight" });
  expect(document.activeElement).toBe(await row("data"));
  fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
  expect(document.activeElement).toBe(store);
  fireEvent.keyDown(store, { key: "ArrowLeft" });
  expect(screen.queryByText("data", { selector: ".name" })).toBeNull();
});

it("does not show the pinned folders of a disabled connection", async () => {
  setState("connections", [pinnedStore(false)]);
  togglePin("store", "data/");
  render(() => <ToolWindow />);
  await row("store");
  expect(screen.queryByText("data", { selector: ".name" })).toBeNull();
});

it("removes the selection of the tree when the user goes to a tab outside the tree", async () => {
  setState({ connections: [zeppelin("a"), zeppelin("b")] });
  render(() => <ToolWindow />);
  const [first, second] = [await row("a") as HTMLElement, await row("b") as HTMLElement];
  const selected = () => [...document.querySelectorAll('[aria-selected="true"] .name')].map((name) => name.textContent);
  second.focus();
  fireEvent.click(second);
  first.focus();
  fireEvent.click(first);
  expect(selected()).toEqual(["a"]);
  first.blur();
  setState({ activeTab: "conn:b" });
  expect(selected()).toEqual([]);
});

it.each([
  ["removal", "Remove…", () => state.connections.length === 0],
  ["disable", "Disable Connection", () => state.connections[0].enabled === false],
])("closes the tunnel after the %s of the connection and after its last save", async (_, action, isDone) => {
  const save = Promise.withResolvers<void>();
  const closed = () => invoke.mock.calls.filter(([command]) => command === "tunnel_close").map(([, args]) => args);
  setState("connections", [{ ...zeppelin("lab"), tunnel: { sshHost: "jump" } }]);
  zeppelinServer();
  void trackSave("lab", save.promise);
  render(() => <><ToolWindow /><DialogHost /></>);
  await choose("lab", action);
  if (action === "Remove…") await answer("", "Remove");
  await waitFor(() => expect(isDone()).toBe(true));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(closed()).toEqual([]);
  save.resolve();
  await waitFor(() => expect(closed()).toEqual([{ connectionId: "lab" }]));
});

it("keeps the tunnel of a connection that the user enables again before its last save ends", async () => {
  const save = Promise.withResolvers<void>();
  setState("connections", [{ ...zeppelin("lab"), tunnel: { sshHost: "jump" } }]);
  zeppelinServer();
  void trackSave("lab", save.promise);
  render(() => <ToolWindow />);
  await choose("lab", "Disable Connection");
  await choose("lab", "Enable Connection");
  save.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(invoke.mock.calls.map(([command]) => command)).not.toContain("tunnel_close");
});

it("changes nothing when the user keeps the path of a note with a space at its end", async () => {
  call.mockImplementation(async (method: string) => (method === "zeppelin.notes" ? [{ id: "1", path: "/first " }] : null));
  setState("connections", [zeppelin("lab")]);
  setSetting("treeExpanded", { lab: true });
  render(() => <><ToolWindow /><DialogHost /></>);
  await choose("first", "Rename or Move…");
  await answer("/first ", "Rename");
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(call.mock.calls.map(([method]) => method)).not.toContain("zeppelin.note.rename");
});

it("deletes the password of a removed connection only after its last save, which needs the login", async () => {
  const save = Promise.withResolvers<void>();
  const deleted = () => invoke.mock.calls.filter(([command]) => command === "secret_delete").map(([, args]) => args);
  setState("connections", [{ ...zeppelin("lab"), zeppelinAnonymous: false }]);
  zeppelinServer();
  void trackSave("lab", save.promise);
  render(() => <><ToolWindow /><DialogHost /></>);
  await choose("lab", "Remove…");
  await answer("", "Remove");
  await waitFor(() => expect(state.connections).toHaveLength(0));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(deleted()).toEqual([]);
  save.resolve();
  await waitFor(() => expect(deleted().length).toBeGreaterThan(0));
});

it("shows no arrow for a disabled connection, because its content is not in the tree", () => {
  setState("connections", [{ ...zeppelin("on"), id: "on" }, { ...zeppelin("off"), id: "off", enabled: false }]);
  const { container } = render(() => <ToolWindow />);
  const hasArrow = (id: string) => container.querySelector(`[data-id="${id}"] .tree-chev svg`) !== null;
  expect(["on", "off"].map(hasArrow)).toEqual([true, false]);
  expect(container.querySelector('[data-id="off"]')!.hasAttribute("aria-expanded")).toBe(false);
});

it("duplicates and removes a connection, and adds and removes a group, with the command keys", async () => {
  setState({ connections: [kafka("first")], groups: [{ id: "g", name: "Lab" }] });
  render(() => <><ToolWindow /><DialogHost /></>);
  const names = () => state.connections.map((c) => c.name);

  fireEvent.keyDown(await row("first"), { key: "d", metaKey: true });
  expect(names()).toHaveLength(2);
  const copy = names().find((name) => name !== "first")!;
  fireEvent.keyDown(await row(copy), { key: "Backspace", metaKey: true });
  await answer("", "Remove");
  await waitFor(() => expect(names()).toEqual(["first"]));

  fireEvent.keyDown(await row("Lab"), { key: "N", metaKey: true, shiftKey: true });
  expect(state.groups.map((g) => [g.name, g.parentId])).toEqual([["Lab", undefined], ["New Group", "g"]]);
  fireEvent.keyDown(await row("Lab"), { key: "Backspace", metaKey: true });
  await answer("", "Remove Group");
  await waitFor(() => expect(state.groups.map((g) => [g.name, g.parentId])).toEqual([["New Group", undefined]]));
});
