// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import DialogHost from "../components/DialogHost";
import PopupMenu from "../components/PopupMenu";
import type { Connection } from "../connections/types";
import { fallbackMenu, setFallbackMenu } from "../contextmenu";
import { dismissDialogs } from "../dialogs";
import { dropTargetOf, uploadDroppedFiles } from "../dragdrop";
import { dispatchSidecarNotification } from "../sidecarEvents";
import { pinnedFolders, togglePin } from "../pinnedFolders";
import { clearMessages, endTask, messages, stopTask, tasks } from "../status";
import { setState } from "../store";
import { openFolder } from "../viewRequests";
import FileSystemView from "./FileSystemView";
import { queryClient } from "./spark/query";

const call = vi.hoisted(() => vi.fn());
const invoke = vi.hoisted(() => vi.fn(async () => null));
const copyText = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../sidecar", () => ({ callSidecar: call }));
vi.mock("../contextmenu", async (original) => ({ ...await original<object>(), copyText }));
vi.mock("@tauri-apps/plugin-store", () => ({ Store: { load: async () => ({ get: async () => null, set: async () => {}, save: async () => {} }) } }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: async ({ directory }: { directory?: boolean }) => (directory ? "/tmp" : null) }));

const HOME = "/home/me";
const RETRY_MS = 4000;
const conn: Connection = { id: "s", name: "s", type: "sftp", authType: "none", sftp: { sshHost: "box" } };
const item = (pathSuffix: string, type: string, link = false) =>
  ({ pathSuffix, path: `${HOME}/${pathSuffix}`, type, link, length: 5, permission: "755" });

let answers: Record<string, (params: Record<string, unknown>) => unknown>;
beforeEach(() => {
  answers = {
    "sftp.home": () => ({ path: HOME }),
    "sftp.list": () => [
      item("data", "DIRECTORY"), item("current", "DIRECTORY", true), item("a:b.log", "FILE"), item("agent.sock", "OTHER"),
    ],
    "sftp.read": () => ({ bytes: 5, binary: false, text: "hello" }),
  };
  call.mockImplementation(async (method: string, params: Record<string, unknown>) => answers[method]?.(params) ?? {});
  setState({ connections: [conn], tabs: [], activeTab: null });
});
afterEach(() => { dismissDialogs(); cleanup(); setFallbackMenu(null); queryClient.clear(); clearMessages(); tasks().forEach((t) => endTask(t.id)); vi.clearAllMocks(); setState({ settings: {} }); });

const callsOf = (method: string) => call.mock.calls.filter(([m]) => m === method).map(([, params]) => params);
const listed = () => callsOf("sftp.list").map((params) => params.path);
const pathInput = () => document.querySelector<HTMLInputElement>(".hdfs-path")!;
const cell = (name: string) => screen.findByText(name, { selector: "td" });

function show() {
  render(() => (
    <>
      <FileSystemView conn={conn} service="sftp" tabKey="conn:s" />
      <DialogHost />
      {fallbackMenu() && <PopupMenu {...fallbackMenu()!} onClose={() => setFallbackMenu(null)} />}
    </>
  ));
}

async function choose(name: string, action: string) {
  fireEvent.contextMenu(await cell(name));
  fireEvent.click(await screen.findByText(action));
}

it("opens the home folder of the server and shows the kind of each item", async () => {
  show();
  await cell("data");
  expect(listed()).toEqual([HOME]);
  expect(callsOf("sftp.list")[0]).toMatchObject({ sshHost: "box" });
  expect(pathInput().value).toBe(HOME);
  const kinds = ["Folder", "Folder link", "File", "Other"];
  for (const kind of kinds) expect(screen.getByText(kind, { selector: "td" })).toBeTruthy();
  expect(screen.queryByText("Replication")).toBeNull();
});

it.each([
  ["the user", () => { fireEvent.input(pathInput(), { target: { value: "/srv" } }); fireEvent.keyDown(pathInput(), { key: "Enter" }); }],
  ["a folder request", () => openFolder(conn, "/srv")],
])("keeps the folder that %s opens before the home folder is known", async (_, open) => {
  const home = Promise.withResolvers<unknown>();
  answers["sftp.home"] = () => home.promise;
  show();
  await waitFor(() => expect(callsOf("sftp.home")).toHaveLength(1));
  expect(dropTargetOf(document.querySelector(".editor"))).toBeNull();
  open();
  await cell("data");
  home.resolve({ path: HOME });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(listed()).toEqual(["/srv"]);
  expect(pathInput().value).toBe("/srv");
});

it("shows the error of the home folder and reads it again on Retry", async () => {
  answers["sftp.home"] = () => { throw new Error("Permission denied (publickey)"); };
  show();
  await screen.findByText(/Permission denied/, {}, { timeout: RETRY_MS });
  expect(listed()).toEqual([]);
  answers["sftp.home"] = () => ({ path: HOME });
  fireEvent.click(screen.getByText("Retry"));
  await cell("data");
});

it("does not read, download or drag an item that is not a file or a folder", async () => {
  show();
  const other = await cell("agent.sock");
  fireEvent.click(other);
  await screen.findByText("This item is not a file or a folder, so the app cannot read it.");
  expect(screen.queryByText("Download")).toBeNull();
  expect(callsOf("sftp.read")).toEqual([]);
  fireEvent.dragStart(other);
  expect(invoke).not.toHaveBeenCalledWith("drag_file_promise", expect.anything());
  fireEvent.dragStart(await cell("a:b.log"));
  expect(invoke).toHaveBeenCalledWith("drag_file_promise", expect.objectContaining({
    method: "sftp.download", params: expect.objectContaining({ sshHost: "box", path: `${HOME}/a:b.log` }),
  }));
});

it("downloads a folder but not a link to a folder", async () => {
  show();
  fireEvent.contextMenu(await cell("current"));
  await screen.findByText("Copy Path");
  expect(screen.queryByText("Download…")).toBeNull();
  answers["sftp.list"] = () => [item("a.log", "FILE")];
  await choose("data", "Download…");
  await waitFor(() => expect(callsOf("sftp.download")).toEqual([
    expect.objectContaining({ sshHost: "box", path: `${HOME}/a.log`, folder: "/tmp/data", relativePath: ["a.log"] }),
  ]));
});

it.each([
  ["data", `The app deletes the folder ${HOME}/data and all its content from the server. You cannot undo this.`, true],
  ["current", `The app deletes only the link ${HOME}/current, and not its target. You cannot undo this.`, false],
])("tells what the delete of %s removes", async (name, message, recursive) => {
  show();
  await choose(name, "Delete…");
  await screen.findByText(message);
  fireEvent.click(screen.getByText("Delete", { selector: ".modal button" }));
  await waitFor(() => expect(callsOf("sftp.delete")).toEqual([expect.objectContaining({ path: `${HOME}/${name}`, recursive })]));
  expect("transferId" in callsOf("sftp.delete")[0]).toBe(recursive);
  await waitFor(() => expect(messages().map((m) => m.text)).toEqual([`Deleted "${name}"`]));
});

it("shows the progress of a folder delete, and a stop gives the number of deleted items as information", async () => {
  const answer = Promise.withResolvers<unknown>();
  answers["sftp.delete"] = () => answer.promise;
  answers["transfer.cancel"] = () => ({ stopped: true });
  show();
  await choose("data", "Delete…");
  fireEvent.click(await screen.findByText("Delete", { selector: ".modal button" }));
  await waitFor(() => expect(callsOf("sftp.delete")).toHaveLength(1));
  const id = callsOf("sftp.delete")[0].transferId;
  dispatchSidecarNotification({ method: "transfer.progress", params: { id, done: 1200, total: null } });
  expect(tasks().map((t) => t.label)).toEqual([`Deleting "data"… ${(1200).toLocaleString()} items`]);
  stopTask(tasks()[0].id);
  expect(callsOf("transfer.cancel")).toEqual([{ id }]);
  expect(listed()).toEqual([HOME]);
  answer.reject("-32011: The app deleted 1200 items before the stop.");
  await waitFor(() => expect(listed()).toEqual([HOME, HOME]));
  expect(messages().map((m) => [m.kind, m.text])).toEqual(
    [["info", 'Stopped the delete of "data". The app deleted 1200 items before the stop.']]);
  expect(tasks()).toEqual([]);
});

it("accepts a colon in a name and refuses a slash", async () => {
  show();
  await cell("data");
  fireEvent.click(screen.getByText("New folder"));
  const input = await screen.findByPlaceholderText("Name");
  fireEvent.input(input, { target: { value: "a/b" } });
  fireEvent.click(screen.getByText("Create"));
  expect(screen.getByRole("alert").textContent).toBe("A name cannot be empty and cannot contain /");
  fireEvent.input(input, { target: { value: "10:30" } });
  fireEvent.click(screen.getByText("Create"));
  await waitFor(() => expect(callsOf("sftp.mkdir")).toEqual([expect.objectContaining({ path: `${HOME}/10:30` })]));
});

it("refuses the name of an item in the open folder and keeps the dialog open", async () => {
  show();
  await choose("data", "Rename…");
  const enter = async (name: string, confirm: string) => {
    fireEvent.input(await screen.findByPlaceholderText("Name"), { target: { value: name } });
    fireEvent.click(screen.getByText(confirm, { selector: ".modal button" }));
    return screen.getByRole("alert").textContent;
  };
  expect(await enter("a:b.log", "Rename")).toBe('"a:b.log" already exists.');
  fireEvent.click(screen.getByText("Cancel"));
  fireEvent.click(screen.getByText("New folder"));
  expect(await enter("data", "Create")).toBe('"data" already exists.');
  expect([...callsOf("sftp.rename"), ...callsOf("sftp.mkdir")]).toEqual([]);
});

it("refuses a name that looks the same as an existing one, but lets the user compose the name of the item itself", async () => {
  const [decomposed, composed] = ["cafe\u0301", "caf\u00e9"];
  answers["sftp.list"] = () => [item(decomposed, "FILE"), item("a.log", "FILE")];
  show();
  const enter = async (name: string, confirm: string) => {
    fireEvent.input(await screen.findByPlaceholderText("Name"), { target: { value: name } });
    fireEvent.click(screen.getByText(confirm, { selector: ".modal button" }));
  };
  await choose("a.log", "Rename…");
  await enter(composed, "Rename");
  expect(screen.getByRole("alert").textContent).toBe(`"${composed}" already exists.`);
  fireEvent.click(screen.getByText("Cancel"));
  fireEvent.click(screen.getByText("New folder"));
  await enter(composed, "Create");
  expect(screen.getByRole("alert").textContent).toBe(`"${composed}" already exists.`);
  fireEvent.click(screen.getByText("Cancel"));
  await choose(decomposed, "Rename…");
  await enter(composed, "Rename");
  await waitFor(() => expect(callsOf("sftp.rename")).toEqual([
    expect.objectContaining({ path: `${HOME}/${decomposed}`, destination: `${HOME}/${composed}` }),
  ]));
});

it("accepts a permission of three or four octal digits", async () => {
  show();
  await choose("data", "Change Permission…");
  const input = await screen.findByPlaceholderText("Permission");
  fireEvent.input(input, { target: { value: "77" } });
  fireEvent.click(screen.getByText("Change"));
  expect(screen.getByRole("alert").textContent).toBe("A permission has three or four octal digits, for example 644.");
  fireEvent.input(input, { target: { value: "4755" } });
  fireEvent.click(screen.getByText("Change"));
  await waitFor(() => expect(callsOf("sftp.setPermission")).toEqual([expect.objectContaining({ permission: "4755" })]));
});

it("uploads dropped files to the open folder and asks before it replaces a file", async () => {
  show();
  const target = dropTargetOf(await cell("data"));
  expect(target).toEqual({ kind: "sftp", connId: "s", path: HOME });
  answers["sftp.upload"] = () => {
    if (callsOf("sftp.upload").at(-1).overwrite) return {};
    throw new Error("The file already exists");
  };
  const upload = uploadDroppedFiles(["/tmp/new.csv"], target!);
  fireEvent.click(await screen.findByText("Replace"));
  await upload;
  expect(callsOf("sftp.upload")).toEqual([false, true].map((overwrite) =>
    expect.objectContaining({ sshHost: "box", path: `${HOME}/new.csv`, source: "/tmp/new.csv", overwrite })));
  await waitFor(() => expect(listed()).toEqual([HOME, HOME]));
});

it("uploads a folder that the user chooses with the keyboard in the Upload menu", async () => {
  answers["transfer.localFiles"] = () =>
    ({ folder: true, folders: [], files: [{ path: "/tmp/a", relativePath: ["a"], size: 5 }], skipped: 0 });
  answers["sftp.upload"] = () => ({ bytes: 5 });
  show();
  await cell("data");
  fireEvent.click(screen.getByText("Upload"));
  for (const key of ["ArrowDown", "ArrowDown", "Enter"]) fireEvent.keyDown(window, { key });
  await screen.findByText('Upload the folder "tmp"?');
  fireEvent.click(screen.getByText("Upload", { selector: ".modal button" }));
  await waitFor(() => expect(callsOf("sftp.upload")).toEqual([
    expect.objectContaining({ path: `${HOME}/tmp/a`, source: "/tmp/a", overwrite: false }),
  ]));
});

it("does not offer a change of the permission for a link", async () => {
  show();
  fireEvent.contextMenu(await cell("current"));
  await screen.findByText("Rename…");
  expect(screen.queryByText("Change Permission…")).toBeNull();
});

async function chooseForSeveral(names: string[], action: string) {
  for (const [i, name] of names.entries()) fireEvent.click(await cell(name), { metaKey: i > 0 });
  await choose(names[0], action);
}

it("shows the number and the size of several selected items, and reads none of them", async () => {
  answers["sftp.list"] = () => [item("data", "DIRECTORY"), item("logs", "DIRECTORY"), item("a.log", "FILE"), item("b.log", "FILE")];
  show();
  fireEvent.click(await cell("a.log"));
  fireEvent.click(await cell("b.log"), { metaKey: true });
  fireEvent.click(await cell("data"), { metaKey: true });
  await screen.findByText("3 items selected");
  expect(screen.getByText("2 files, 10 B")).toBeTruthy();
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(callsOf("sftp.read")).toEqual([]);
  fireEvent.click(await cell("data"));
  fireEvent.click(await cell("logs"), { metaKey: true });
  await screen.findByText("2 items selected");
  expect(screen.queryByText(/files?, /)).toBeNull();
});

it("offers only the actions for several items, and copies their paths", async () => {
  show();
  await chooseForSeveral(["data", "a:b.log"], "Copy Paths");
  fireEvent.contextMenu(await cell("data"));
  await screen.findByText("Copy Paths");
  expect([...document.querySelectorAll("[role=menuitem]")].map((el) => el.textContent))
    .toEqual(["Download 2 Items…", "Copy Paths", "Delete 2 Items…"]);
  expect(copyText).toHaveBeenCalledWith(`${HOME}/data\n${HOME}/a:b.log`);
});

it("downloads several items to one folder", async () => {
  show();
  answers["sftp.download"] = () => ({ bytes: 5 });
  await chooseForSeveral(["current", "a:b.log"], "Download 2 Items…");
  await waitFor(() => expect(messages().map((m) => m.text)).toEqual(
    ["Saved 1 file (5 B) to /tmp. The app did not save 1 link or special item."]));
  expect(callsOf("sftp.download")).toEqual([expect.objectContaining({ folder: "/tmp", relativePath: ["a:b.log"] })]);
});

it("deletes the confirmed items one after the other, and a link without its target", async () => {
  show();
  await chooseForSeveral(["data", "current", "a:b.log"], "Delete 3 Items…");
  await screen.findByText("Delete 3 items?");
  expect(document.querySelector(".dialog-message")!.textContent).toBe(
    "current\ndata\na:b.log\n\nThe app deletes this selection from the server. You cannot undo this. "
    + "The delete of a folder also deletes all its content. The delete of a link does not delete its target.");
  expect(callsOf("sftp.delete")).toEqual([]);
  // A list that changes during the confirmation must not change what the app deletes.
  answers["sftp.list"] = () => [item("other", "FILE")];
  await queryClient.invalidateQueries();
  await cell("other");
  fireEvent.click(screen.getByText("Delete", { selector: ".modal button" }));
  await waitFor(() => expect(messages().map((m) => m.text)).toEqual(["Deleted 3 items"]));
  expect(callsOf("sftp.delete").map((p) => [p.path, p.recursive]))
    .toEqual([[`${HOME}/current`, false], [`${HOME}/data`, true], [`${HOME}/a:b.log`, false]]);
  await waitFor(() => expect(listed()).toHaveLength(3));
});

const pin = (...names: string[]) => names.forEach((name) => togglePin("s", `${HOME}/${name}`));
const pins = () => pinnedFolders("s").map((path) => path.slice(HOME.length + 1));

it("changes the pinned folders after a rename of their folder, not after a failure", async () => {
  pin("data", "data/raw", "database");
  show();
  const renameData = async () => {
    await choose("data", "Rename…");
    fireEvent.input(document.querySelector(".modal input")!, { target: { value: "archive" } });
    fireEvent.click(screen.getByText("Rename", { selector: ".modal button" }));
  };
  answers["sftp.rename"] = () => { throw new Error("Permission denied"); };
  await renameData();
  await waitFor(() => expect(messages()).toHaveLength(1));
  expect(pins()).toEqual(["data", "data/raw", "database"]);
  answers["sftp.rename"] = () => ({});
  await renameData();
  await waitFor(() => expect(pins()).toEqual(["archive", "archive/raw", "database"]));
});

it.each([
  ["one folder", ["data"], "Delete…"],
  ["one link", ["current"], "Delete…"],
  ["several items", ["data", "current"], "Delete 2 Items…"],
])("removes the pinned folders after a delete of %s", async (_, names, action) => {
  pin("other", ...names, `${names[0]}/raw`);
  show();
  await chooseForSeveral(names, action);
  fireEvent.click(await screen.findByText("Delete", { selector: ".modal button" }));
  await waitFor(() => expect(pins()).toEqual(["other"]));
});

it("removes only the pins of the deleted folders when a delete of several items fails for one", async () => {
  answers["sftp.delete"] = (params) => { if (params.path === `${HOME}/data`) throw new Error("Permission denied"); return {}; };
  answers["sftp.deleteFolder"] = answers["sftp.delete"];
  pin("data", "current");
  show();
  await chooseForSeveral(["data", "current"], "Delete 2 Items…");
  fireEvent.click(await screen.findByText("Delete", { selector: ".modal button" }));
  await waitFor(() => expect(pins()).toEqual(["data"]));
});

it("tells that the list hides a new name that starts with a dot, but not when it shows hidden files", async () => {
  const HIDDEN_NOTE = " The name starts with a dot, so the list hides it.";
  show();
  await cell("data");
  const enterName = async (name: string, action: string) => {
    clearMessages();
    fireEvent.input(await screen.findByPlaceholderText("Name"), { target: { value: name } });
    fireEvent.click(screen.getByText(action, { selector: ".modal button" }));
    await waitFor(() => expect(messages()).toHaveLength(1));
    return messages()[0].text;
  };
  const create = (name: string) => {
    fireEvent.click(screen.getByText("New folder"));
    return enterName(name, "Create");
  };
  expect(await create(".cache")).toBe(`Created ".cache".${HIDDEN_NOTE}`);
  await choose("data", "Rename…");
  expect(await enterName(".data", "Rename")).toBe(`Renamed "data" to ".data".${HIDDEN_NOTE}`);
  expect(await create("cache")).toBe('Created "cache"');
  fireEvent.click(screen.getByRole("button", { name: "Show hidden files" }));
  expect(await create(".cache")).toBe('Created ".cache"');
});

it("goes to the parent folder with Command and the up arrow, but not above the root", async () => {
  show();
  const table = (await cell("data")).closest("table")!;
  const up = () => fireEvent.keyDown(table, { key: "ArrowUp", metaKey: true });
  fireEvent.keyDown(table, { key: "ArrowUp", metaKey: true, shiftKey: true });
  expect(pathInput().value).toBe("/home/me");
  up();
  await waitFor(() => expect(pathInput().value).toBe("/home"));
  up();
  await waitFor(() => expect(pathInput().value).toBe("/"));
  up();
  expect(pathInput().value).toBe("/");
});

it("shows the folders first and the file 2 before the file 10", async () => {
  answers["sftp.list"] = () => [item("logs", "DIRECTORY"), item("part-1", "FILE"), item("part-10", "FILE"), item("part-2", "FILE")];
  show();
  await cell("part-10");
  const names = [...document.querySelectorAll("tr[data-row]")].map((row) => row.querySelector("td")!.textContent);
  expect(names).toEqual(["logs", "part-1", "part-2", "part-10"]);
});

it("changes nothing when the user keeps a name with a space at its start, and sends a changed name composed and trimmed", async () => {
  answers["sftp.list"] = () => [item(" data", "DIRECTORY")];
  show();
  const accept = () => fireEvent.click(screen.getByText("Rename", { selector: ".modal button" }));
  await choose("data", "Rename…");
  accept();
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(callsOf("sftp.rename")).toEqual([]);
  await choose("data", "Rename…");
  fireEvent.input(await screen.findByPlaceholderText("Name"), { target: { value: " cafe\u0301" } });
  accept();
  await waitFor(() => expect(callsOf("sftp.rename")).toEqual([
    expect.objectContaining({ path: `${HOME}/ data`, destination: `${HOME}/caf\u00e9` }),
  ]));
});
