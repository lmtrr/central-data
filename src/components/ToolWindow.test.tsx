// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { beforeEach, expect, it, vi } from "vitest";
import type { MenuItem } from "./PopupMenu";
import type { Connection } from "../connections/types";
import { addImported, renameConnection, setSetting, setSidebarModeRaw, setState, state } from "../store";
import { dropTargetOf } from "../dragdrop";
import { messages, clearMessages } from "../status";
import { queryClient } from "../views/spark/query";
import DialogHost from "./DialogHost";
import ToolWindow from "./ToolWindow";

const call = vi.hoisted(() => vi.fn());
const invoke = vi.hoisted(() => vi.fn());
const menus = vi.hoisted(() => ({ items: [] as MenuItem[] }));
vi.mock("../sidecar", () => ({ callSidecar: call }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("../contextmenu", () => ({
  copyText: vi.fn(),
  openContextMenu: (event: Event, items: MenuItem[]) => { event.stopPropagation(); menus.items = items; },
}));

const zeppelin = (id: string): Connection =>
  ({ id, name: id, type: "zeppelin", url: `http://${id}`, authType: "none", zeppelinAnonymous: true, enabled: true });

beforeEach(() => {
  cleanup();
  clearMessages();
  queryClient.clear();
  invoke.mockReset().mockResolvedValue(null);
  call.mockReset();
  setState({ connections: [], tabs: [], activeTab: null });
  setSetting("treeExpanded", {});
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
    if (method === "zeppelin.note.create") notes = [...notes, { id: "2", path: params.path }];
    if (method === "zeppelin.note.rename") notes = notes.map((n) => (n.id === params.noteId ? { ...n, path: params.path } : n));
    if (method === "zeppelin.note.delete") notes = notes.filter((n) => n.id !== params.noteId);
    return null;
  });
}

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
  fireEvent.click(dialogButton("OK"));
  await waitFor(() => expect(state.connections[0].url).toBe("http://new"));
  await waitFor(() => expect(queryClient.getQueryData(key)).toBeUndefined());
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
  fireEvent.click(dialogButton("OK"));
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
  fireEvent.click(dialogButton("OK"));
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
  fireEvent.click(dialogButton("OK"));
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

it("fills the known settings of an S3 provider that the user picks in the menu", () => {
  render(() => <ToolWindow />);
  fireEvent.click(screen.getByText("Add connection", { selector: "button" }));
  fireEvent.click(screen.getByText("Google Cloud Storage", { selector: ".add-conn-label" }));
  screen.getByText("New Google Cloud Storage Connection");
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
  fireEvent.click(dialogButton("OK"));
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
  fireEvent.dblClick(await row("store"));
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
