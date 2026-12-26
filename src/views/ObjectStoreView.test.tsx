// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Connection } from "../connections/types";
import { createSignal, Show } from "solid-js";
import BreadcrumbTrail from "../components/BreadcrumbTrail";
import { DOUBLE_CLICK_MS } from "../components/heldPane";
import DialogHost from "../components/DialogHost";
import PopupMenu from "../components/PopupMenu";
import { fallbackMenu, setFallbackMenu } from "../contextmenu";
import { dismissDialogs } from "../dialogs";
import { dropTargetOf } from "../dragdrop";
import { formatTime } from "../format";
import { dispatchSidecarNotification } from "../sidecarEvents";
import { requestRefresh } from "../refresh";
import { clearMessages, messages, stopTask, tasks } from "../status";
import { pinnedFolders, togglePin } from "../pinnedFolders";
import { setState } from "../store";
import { openFolder } from "../viewRequests";
import { queryClient } from "./spark/query";
import { normalizePrefix, parentPrefix } from "./objectFolder";
import ObjectStoreView from "./ObjectStoreView";

const call = vi.hoisted(() => vi.fn());
const save = vi.hoisted(() => vi.fn());
const open = vi.hoisted(() => vi.fn());
const dragOut = vi.hoisted(() => vi.fn());
vi.mock("../dragout", () => ({ dragOut }));
const copyText = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../sidecar", () => ({ callSidecar: call }));
vi.mock("@tauri-apps/plugin-store", () => ({ Store: { load: async () => ({ get: async () => null, set: async () => {}, save: async () => {} }) } }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save, open }));
vi.mock("../contextmenu", async (original) => ({ ...await original<object>(), copyText }));

const conn = {
  id: "c", name: "c", type: "s3", authType: "basic", username: "AKID", s3: { bucket: "b", region: "r" },
} as Connection;

const folder = (path: string) => ({ name: path.split("/").at(-2), path });
const object = (key: string, size = 5) =>
  ({ name: key.split("/").at(-1), key, size, lastModified: "2024-01-01T00:00:00Z", storageClass: "STANDARD" });
const page = (folders: unknown[], objects: unknown[], nextToken: string | null = null) => ({ folders, objects, nextToken });

type Params = Record<string, unknown>;
let answers: Record<string, (params: Params) => unknown>;
const callsOf = (method: string) => call.mock.calls.filter(([m]) => m === method).map(([, params]) => params as Params);
const show = () => render(() => <ObjectStoreView conn={conn} tabKey="conn:c" />);
const showWithMenus = () => render(() => (
  <>
    <ObjectStoreView conn={conn} tabKey="conn:c" />
    <DialogHost />
    <Show when={fallbackMenu()}>{(menu) => <PopupMenu {...menu()} onClose={() => setFallbackMenu(null)} />}</Show>
  </>
));
const pathInput = () => screen.getByLabelText("Path") as HTMLInputElement;

beforeEach(() => {
  answers = {
    "s3.list": ({ prefix }) => prefix === ""
      ? page([folder("data/")], [object("a.txt"), object("t.csv"), object("empty.txt", 0)])
      : page([], [object(`${prefix}inner.txt`)]),
    "s3.read": () => ({ offset: 0, bytes: 5, binary: false, text: "hello" }),
    "s3.preview": () => ({ schema: [{ name: "id" }], rows: [["row-1"]] }),
    "s3.download": () => ({ bytes: 5 }),
  };
  call.mockImplementation(async (method: string, params: Params) => answers[method](params));
});
afterEach(() => { dismissDialogs(); cleanup(); clearMessages(); setFallbackMenu(null); queryClient.clear(); vi.clearAllMocks(); setState({ settings: {} }); });

it("opens a folder above the current one from the header", async () => {
  setState({ activeTab: "conn:c" });
  render(() => <><BreadcrumbTrail /><ObjectStoreView conn={conn} tabKey="conn:c" /></>);
  await screen.findByText("a.txt");
  fireEvent.input(pathInput(), { target: { value: "data/2024//01/" } });
  fireEvent.keyDown(pathInput(), { key: "Enter" });
  expect(screen.queryByRole("button", { name: "01" })).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "2024" }));
  expect(pathInput().value).toBe("data/2024/");
  fireEvent.click(screen.getByRole("button", { name: "b" }));
  expect(pathInput().value).toBe("");
});

it("opens a requested folder in a new view and in an open view", async () => {
  openFolder(conn, "data/");
  show();
  await screen.findByText("inner.txt");
  expect(pathInput().value).toBe("data/");
  openFolder(conn, "data/2024/");
  await waitFor(() => expect(pathInput().value).toBe("data/2024/"));
});

it("opens a folder with a double-click and goes back with Command and the up arrow", async () => {
  show();
  fireEvent.dblClick(await screen.findByText("data"));
  await screen.findByText("inner.txt");
  expect(pathInput().value).toBe("data/");
  expect(callsOf("s3.list").at(-1)).toMatchObject({ bucket: "b", region: "r", username: "AKID", prefix: "data/" });
  fireEvent.keyDown(document.querySelector("table")!, { key: "ArrowUp", metaKey: true });
  await screen.findByText("a.txt");
  expect(pathInput().value).toBe("");
});

it("reads a typed path only after Enter", async () => {
  show();
  await screen.findByText("a.txt");
  fireEvent.input(pathInput(), { target: { value: "s3://b/logs" } });
  fireEvent.input(screen.getByPlaceholderText("Filter"), { target: { value: "a" } });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(callsOf("s3.list")).toHaveLength(1);
  fireEvent.keyDown(pathInput(), { key: "Enter" });
  await screen.findByText("inner.txt");
  expect(callsOf("s3.list").at(-1)).toMatchObject({ prefix: "logs/" });
});

it("filters the loaded items by name", async () => {
  show();
  await screen.findByText("a.txt");
  fireEvent.input(screen.getByPlaceholderText("Filter"), { target: { value: "csv" } });
  await waitFor(() => expect(screen.queryByText("a.txt")).toBeNull());
  expect(screen.getByText("t.csv")).toBeTruthy();
});

it("shows that a list is partial and adds the next page", async () => {
  answers["s3.list"] = ({ continuationToken }) =>
    continuationToken === "next" ? page([], [object("second.txt")]) : page([], [object("first.txt")], "next");
  show();
  await screen.findByText("first.txt");
  expect(screen.getByText(/This list is partial. The app loaded 1 item\./)).toBeTruthy();
  fireEvent.click(screen.getByText("Load more"));
  await screen.findByText("second.txt");
  expect(screen.getByText("first.txt")).toBeTruthy();
  expect(screen.queryByText("Load more")).toBeNull();
});

it("shows a folder one time when two pages have it", async () => {
  answers["s3.list"] = ({ continuationToken }) =>
    continuationToken === "next" ? page([folder("raw/")], [object("second.txt")]) : page([folder("raw/")], [], "next");
  show();
  await screen.findByText("raw");
  fireEvent.click(screen.getByText("Load more"));
  await screen.findByText("second.txt");
  expect(screen.getAllByText("raw")).toHaveLength(1);
});

it("ignores a late answer for a folder that the user left", async () => {
  let answerSlow = (_page: unknown) => {};
  answers["s3.list"] = ({ prefix }) => prefix === "slow/"
    ? new Promise((resolve) => { answerSlow = resolve; })
    : page([folder("slow/")], [object("root.txt")]);
  show();
  fireEvent.dblClick(await screen.findByText("slow"));
  await waitFor(() => expect(callsOf("s3.list")).toHaveLength(2));
  fireEvent.click(screen.getByTitle("Parent folder (⌘↑)"));
  await screen.findByText("root.txt");
  answerSlow(page([], [object("slow/late.txt")]));
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(screen.queryByText("late.txt")).toBeNull();
  expect(screen.getByText("root.txt")).toBeTruthy();
});

it("shows a text preview, a table preview, or a note for an empty object", async () => {
  show();
  fireEvent.click(await screen.findByText("a.txt"));
  await screen.findByText("hello");
  fireEvent.click(screen.getByText("t.csv"));
  await screen.findByText("row-1");
  fireEvent.click(screen.getByText("empty.txt"));
  await screen.findByText("This object is empty.");
  expect(callsOf("s3.read").map((p) => p.key)).toEqual(["a.txt"]);
  expect(callsOf("s3.preview").map((p) => p.key)).toEqual(["t.csv"]);
});

it("shows the start of a gzip text file and a compressed CSV file as a table", async () => {
  answers["s3.list"] = () => page([], [object("a.log.gz", 5e6), object("t.csv.gz")]);
  answers["s3.read"] = () => ({ offset: 0, bytes: 1048576, binary: false, text: "hello", truncated: true });
  show();
  fireEvent.click(await screen.findByText("a.log.gz"));
  await screen.findByText("The first 1.0 MiB of the decompressed file are shown. Download the file to see all of it.");
  expect(callsOf("s3.read")).toEqual([expect.objectContaining({ key: "a.log.gz", gzip: true, length: 1048576 })]);
  expect(screen.queryByText("Show more")).toBeNull();
  fireEvent.click(screen.getByText("t.csv.gz"));
  await screen.findByText("row-1");
  expect(callsOf("s3.preview").map((p) => p.key)).toEqual(["t.csv.gz"]);
});

it("opens a JSON Lines file as a table and reads its text only after the switch", async () => {
  answers["s3.list"] = () => page([], [object("a.jsonl"), object("b.jsonl")]);
  show();
  fireEvent.click(await screen.findByText("a.jsonl"));
  await screen.findByText("row-1");
  expect(callsOf("s3.read")).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Text" }));
  await screen.findByText("hello");
  expect(screen.queryByText("row-1")).toBeNull();
  expect(callsOf("s3.read").map((p) => p.key)).toEqual(["a.jsonl"]);
  fireEvent.click(screen.getByText("b.jsonl"));
  await screen.findByText("row-1");
  expect(callsOf("s3.preview").map((p) => p.key)).toEqual(["a.jsonl", "b.jsonl"]);
  expect(callsOf("s3.read")).toHaveLength(1);
});

it("reads only the last object when the arrow keys move the selection fast", async () => {
  answers["s3.list"] = () => page([], [object("1.txt"), object("2.txt"), object("3.txt")]);
  show();
  const first = await screen.findByText("1.txt");
  const table = first.closest("table")!;
  fireEvent.click(first);
  fireEvent.keyDown(table, { key: "ArrowDown" });
  fireEvent.keyDown(table, { key: "ArrowDown" });
  await screen.findByText("hello");
  expect(callsOf("s3.read").map((p) => p.key)).toEqual(["3.txt"]);
});

it("downloads the selected object to the chosen file", async () => {
  save.mockResolvedValue("/tmp/out.txt");
  show();
  fireEvent.click(await screen.findByText("a.txt"));
  fireEvent.click(await screen.findByText("Download"));
  await waitFor(() => expect(callsOf("s3.download")).toHaveLength(1));
  expect(save).toHaveBeenCalledWith({ defaultPath: "a.txt" });
  expect(callsOf("s3.download")[0]).toMatchObject({ bucket: "b", key: "a.txt", dest: "/tmp/out.txt" });
});

it("downloads a folder from its menu to a new folder in the chosen folder", async () => {
  open.mockResolvedValue("/tmp");
  answers["transfer.createFolder"] = () => ({});
  showWithMenus();
  fireEvent.contextMenu(await screen.findByText("data"));
  fireEvent.click(await screen.findByText("Download…"));
  await waitFor(() => expect(callsOf("s3.download")).toEqual([
    expect.objectContaining({ bucket: "b", key: "data/inner.txt", folder: "/tmp/data", relativePath: ["inner.txt"] }),
  ]));
});

it("drags an object but not a folder out of the window", async () => {
  show();
  fireEvent.dragStart((await screen.findByText("data")).closest("tr")!);
  fireEvent.dragStart(screen.getByText("a.txt").closest("tr")!);
  expect(dragOut.mock.calls.map(([file]) => file)).toEqual([{
    name: "a.txt", method: "s3.download", connectionId: "c", params: expect.objectContaining({ bucket: "b", key: "a.txt" }),
  }]);
});

it("copies the S3 URI and the key", async () => {
  show();
  fireEvent.dblClick(await screen.findByText("data"));
  fireEvent.click(await screen.findByText("inner.txt"));
  fireEvent.click(await screen.findByText("Copy S3 URI"));
  fireEvent.click(screen.getByText("Copy key"));
  expect(copyText.mock.calls).toEqual([["s3://b/data/inner.txt"], ["data/inner.txt"]]);
});

it("changes a typed path to a folder prefix", () => {
  expect(["", "/", "/x/y", "x/"].map(normalizePrefix))
    .toEqual(["", "", "x/y/", "x/"]);
});

it("finds the parent of a prefix", () => {
  expect(["a/", "a/b/", "a//"].map(parentPrefix)).toEqual(["", "a/", "a/"]);
});

it("copies a temporary link of an object, but not of a folder", async () => {
  answers["s3.link"] = ({ key }) => ({ url: `https://signed/${String(key)}` });
  showWithMenus();
  fireEvent.contextMenu(await screen.findByText("data"));
  expect(screen.queryByText("Copy Temporary Link")).toBeNull();
  fireEvent.contextMenu(screen.getByText("a.txt"));
  fireEvent.click(await screen.findByText("Copy Temporary Link"));
  await waitFor(() => expect(copyText).toHaveBeenCalledWith("https://signed/a.txt"));
});

it("tells the end of a link that ends with the AWS login", async () => {
  answers["s3.link"] = () => ({ url: "https://signed/a.txt", keysEnd: "2026-12-27T10:20:30Z" });
  showWithMenus();
  fireEvent.contextMenu(await screen.findByText("a.txt"));
  fireEvent.click(await screen.findByText("Copy Temporary Link"));
  await waitFor(() => expect(messages().at(-1)?.text)
    .toContain(`can read the file until ${formatTime("2026-12-27T10:20:30Z")}. Then your AWS login ends.`));
});

it("finds the names in a partial list that start with the filter text", async () => {
  answers["s3.list"] = ({ startsWith }) => startsWith
    ? page([], [object("zeta.txt")])
    : page([], [object("a.txt")], "next");
  show();
  await screen.findByText("a.txt");
  fireEvent.input(screen.getByPlaceholderText("Filter"), { target: { value: "ze" } });
  fireEvent.click(await screen.findByText('Find names that start with "ze"'));
  await screen.findByText("zeta.txt");
  expect(callsOf("s3.list").at(-1)).toMatchObject({ prefix: "", startsWith: "ze" });
  fireEvent.click(screen.getByText("Show all"));
  await screen.findByText("a.txt");
});

it("uploads files to the open folder and replaces a file only after a confirmation", async () => {
  setState("connections", [conn]);
  open.mockResolvedValue(["/tmp/new.txt", "/tmp/inner.txt"]);
  answers["s3.upload"] = ({ key, overwrite }) => {
    if (key === "data/inner.txt" && !overwrite) throw new Error("data/inner.txt already exists.");
    return { bytes: 5 };
  };
  showWithMenus();
  fireEvent.dblClick(await screen.findByText("data"));
  await screen.findByText("inner.txt");
  fireEvent.click(screen.getByText("Upload"));
  fireEvent.click(screen.getByText("Files…"));
  await screen.findByText('Replace "inner.txt"?');
  expect(screen.getByText(/already in s3:\/\/b\/data\//)).toBeTruthy();
  const sent = () => callsOf("s3.upload").map((p) => [p.key, p.source, p.overwrite]);
  const first = [["data/new.txt", "/tmp/new.txt", false], ["data/inner.txt", "/tmp/inner.txt", false]];
  expect(sent()).toEqual(first);
  const lists = callsOf("s3.list").length;
  fireEvent.click(screen.getByText("Replace"));
  await waitFor(() => expect(sent()).toEqual([...first, ["data/inner.txt", "/tmp/inner.txt", true]]));
  await waitFor(() => expect(callsOf("s3.list").length).toBeGreaterThan(lists));
});

it("finds the open S3 folder as the target of dropped files", async () => {
  show();
  const row = await screen.findByText("a.txt");
  expect(dropTargetOf(row)).toEqual({ kind: "s3", connId: "c", path: "" });
  fireEvent.dblClick(screen.getByText("data"));
  expect(dropTargetOf(await screen.findByText("inner.txt"))).toEqual({ kind: "s3", connId: "c", path: "data/" });
});

it("creates a folder in the open folder and refuses a name that is not valid", async () => {
  answers["s3.mkdir"] = () => ({});
  showWithMenus();
  fireEvent.dblClick(await screen.findByText("data"));
  await screen.findByText("inner.txt");
  fireEvent.click(screen.getByText("New folder"));
  const input = await screen.findByPlaceholderText("Name");
  for (const name of ["", "..", "a/b"]) {
    fireEvent.input(input, { target: { value: name } });
    fireEvent.click(screen.getByText("Create"));
    expect(screen.getByRole("alert").textContent).toMatch(/^A name cannot be empty/);
  }
  fireEvent.input(input, { target: { value: "new" } });
  fireEvent.click(screen.getByText("Create"));
  await waitFor(() => expect(callsOf("s3.mkdir").map((p) => p.key)).toEqual(["data/new/"]));
});

async function askToDelete(name: string) {
  fireEvent.contextMenu(await screen.findByText(name));
  fireEvent.click(await screen.findByText("Delete…"));
  await screen.findByText(`Delete "${name}"?`);
}

const confirmDelete = () => fireEvent.click(screen.getByText("Delete", { selector: ".modal button" }));

it("deletes an object only after a confirmation and loads the list again after a failure", async () => {
  answers["s3.delete"] = () => { throw new Error("AccessDenied"); };
  showWithMenus();
  await askToDelete("a.txt");
  expect(callsOf("s3.delete")).toEqual([]);
  confirmDelete();
  await waitFor(() => expect(callsOf("s3.delete")).toEqual([expect.objectContaining({ bucket: "b", key: "a.txt" })]));
  await waitFor(() => expect(callsOf("s3.list")).toHaveLength(2));
});

it("deletes a folder only after a confirmation and shows the number of objects", async () => {
  answers["s3.deleteFolder"] = () => ({ deleted: 3 });
  for (const pinned of ["data/", "data/raw/", "database/"]) togglePin("c", pinned);
  showWithMenus();
  await askToDelete("data");
  expect(screen.getByText(/all objects whose key starts with data\//)).toBeTruthy();
  expect(callsOf("s3.deleteFolder")).toEqual([]);
  confirmDelete();
  await waitFor(() => expect(callsOf("s3.deleteFolder")).toEqual([expect.objectContaining({ prefix: "data/" })]));
  await waitFor(() => expect(messages().map((m) => m.text)).toContain('Deleted "data" (3 objects)'));
  expect(pinnedFolders("c")).toEqual(["database/"]);
});

it("shows the progress of a folder delete, and a stop gives the number of deleted objects as information", async () => {
  const answer = Promise.withResolvers<unknown>();
  answers["s3.deleteFolder"] = () => answer.promise;
  answers["transfer.cancel"] = () => ({ stopped: true });
  showWithMenus();
  await askToDelete("data");
  confirmDelete();
  await waitFor(() => expect(callsOf("s3.deleteFolder")).toHaveLength(1));
  const id = callsOf("s3.deleteFolder")[0].transferId;
  const progress = (done: number) =>
    dispatchSidecarNotification({ method: "transfer.progress", params: { id, done, total: null } });
  expect(tasks().map((t) => t.label)).toEqual(['Deleting "data"…']);
  progress(1);
  expect(tasks().map((t) => t.label)).toEqual(['Deleting "data"… 1 object']);
  progress(1200);
  expect(tasks().map((t) => t.label)).toEqual([`Deleting "data"… ${(1200).toLocaleString()} objects`]);
  stopTask(tasks()[0].id);
  expect(callsOf("transfer.cancel")).toEqual([{ id }]);
  expect(callsOf("s3.list")).toHaveLength(1);
  answer.reject("-32011: The app deleted 1200 objects before the stop.");
  await waitFor(() => expect(callsOf("s3.list")).toHaveLength(2));
  expect(messages().map((m) => [m.kind, m.text])).toEqual(
    [["info", 'Stopped the delete of "data". The app deleted 1200 objects before the stop.']]);
  expect(tasks()).toEqual([]);
});

it("reports a failed folder delete as an error and loads the list again", async () => {
  answers["s3.deleteFolder"] = () => { throw new Error("AccessDenied"); };
  togglePin("c", "data/");
  showWithMenus();
  await askToDelete("data");
  confirmDelete();
  await waitFor(() => expect(callsOf("s3.list")).toHaveLength(2));
  expect(messages().map((m) => [m.kind, m.text])).toEqual([["error", "AccessDenied"]]);
  expect(pinnedFolders("c")).toEqual(["data/"]);
  expect(tasks()).toEqual([]);
});

it("renames an object in its folder and has no rename for a folder", async () => {
  answers["s3.rename"] = () => ({});
  showWithMenus();
  fireEvent.contextMenu(await screen.findByText("data"));
  await screen.findByText("Delete…");
  expect(screen.queryByText("Rename…")).toBeNull();
  fireEvent.dblClick(screen.getByText("data", { selector: "td" }));
  fireEvent.contextMenu(await screen.findByText("inner.txt", { selector: "td" }));
  fireEvent.click(await screen.findByText("Rename…"));
  const input = await screen.findByPlaceholderText("Name");
  const enter = (name: string) => {
    fireEvent.input(input, { target: { value: name } });
    fireEvent.click(screen.getByText("Rename", { selector: ".modal button" }));
  };
  enter("a/b");
  expect(screen.getByRole("alert").textContent).toMatch(/^A name cannot be empty/);
  enter("outer.txt");
  await waitFor(() => expect(callsOf("s3.rename")).toEqual([expect.objectContaining({ key: "data/inner.txt", destination: "data/outer.txt" })]));
});

it("refuses the name of an item in the open folder and keeps the dialog open", async () => {
  answers["s3.rename"] = () => ({});
  answers["s3.mkdir"] = () => ({});
  showWithMenus();
  fireEvent.contextMenu(await screen.findByText("a.txt", { selector: "td" }));
  fireEvent.click(await screen.findByText("Rename…"));
  const enter = async (name: string, confirm: string) => {
    fireEvent.input(await screen.findByPlaceholderText("Name"), { target: { value: name } });
    fireEvent.click(screen.getByText(confirm, { selector: ".modal button" }));
  };
  await enter("t.csv", "Rename");
  expect(screen.getByRole("alert").textContent).toBe('"t.csv" already exists.');
  // An object and a folder can have the same name.
  await enter("data", "Rename");
  await waitFor(() => expect(callsOf("s3.rename")).toHaveLength(1));

  fireEvent.click(screen.getByText("New folder"));
  await enter("data", "Create");
  expect(screen.getByRole("alert").textContent).toBe('"data" already exists.');
  expect(callsOf("s3.mkdir")).toEqual([]);
});

it("refuses a name that looks the same as an existing one, but lets the user compose the name of the item itself", async () => {
  const [decomposed, composed] = ["cafe\u0301", "caf\u00e9"];
  answers["s3.list"] = () => page([folder(`${decomposed}/`)], [object(`${decomposed}.txt`), object("a.txt")]);
  answers["s3.rename"] = () => ({});
  showWithMenus();
  const enter = async (name: string, confirm: string) => {
    fireEvent.input(await screen.findByPlaceholderText("Name"), { target: { value: name } });
    fireEvent.click(screen.getByText(confirm, { selector: ".modal button" }));
  };
  const openRename = async (name: string) => {
    fireEvent.contextMenu(await screen.findByText(name, { selector: "td" }));
    fireEvent.click(await screen.findByText("Rename…"));
  };
  await openRename("a.txt");
  await enter(`${composed}.txt`, "Rename");
  expect(screen.getByRole("alert").textContent).toBe(`"${composed}.txt" already exists.`);
  fireEvent.click(screen.getByText("Cancel"));
  fireEvent.click(screen.getByText("New folder"));
  await enter(composed, "Create");
  expect(screen.getByRole("alert").textContent).toBe(`"${composed}" already exists.`);
  fireEvent.click(screen.getByText("Cancel"));
  await openRename(`${decomposed}.txt`);
  await enter(`${composed}.txt`, "Rename");
  await waitFor(() => expect(callsOf("s3.rename")).toEqual([
    expect.objectContaining({ key: `${decomposed}.txt`, destination: `${composed}.txt` }),
  ]));
});

const sizePart = (objects: number, bytes: number, lastModified: string | null, nextToken: string | null = null) =>
  ({ objects, bytes, lastModified, nextToken });
const sizeRow = (label: string) => screen.getByText(label, { selector: "dt" }).nextElementSibling?.textContent;
const sizeTokens = () => callsOf("s3.folderSize").map((p) => p.continuationToken);

/** Lets the test give the answer of each size request. */
function holdSizeAnswers() {
  const waiting: ((part: unknown) => void)[] = [];
  answers["s3.folderSize"] = () => new Promise((resolve) => { waiting.push(resolve); });
  return waiting;
}

async function calculateSize(name: string) {
  fireEvent.click(await screen.findByText(name));
  fireEvent.click(await screen.findByText("Calculate size"));
}

it("calculates the size of a folder only on request and adds up all parts", async () => {
  const waiting = holdSizeAnswers();
  show();
  fireEvent.click(await screen.findByText("data"));
  await screen.findByText(/S3 can charge for list requests/);
  expect(callsOf("s3.folderSize")).toEqual([]);
  fireEvent.click(screen.getByText("Calculate size"));
  waiting[0](sizePart(2, 1024, "2024-01-02T00:00:00.500Z", "t1"));
  await waitFor(() => expect(sizeRow("Objects")).toBe("2"));
  expect(screen.getByText(/values so far/)).toBeTruthy();
  await waitFor(() => expect(waiting).toHaveLength(2));
  waiting[1](sizePart(1, 512, "2024-01-02T00:00:00Z"));
  await waitFor(() => expect(screen.queryByText(/values so far/)).toBeNull());
  expect(["Objects", "Size", "Last modified"].map(sizeRow)).toEqual(["3", "1.5 KiB", formatTime("2024-01-02T00:00:00.500Z")]);
  expect(callsOf("s3.folderSize")[0]).toMatchObject({ bucket: "b", username: "AKID", prefix: "data/" });
  expect(sizeTokens()).toEqual([undefined, "t1"]);
});

it("keeps the partial size of a folder after Stop and ignores the late answer", async () => {
  const waiting = holdSizeAnswers();
  show();
  await calculateSize("data");
  waiting[0](sizePart(2, 1024, null, "t1"));
  await waitFor(() => expect(waiting).toHaveLength(2));
  fireEvent.click(screen.getByText("Stop"));
  waiting[1](sizePart(5, 5, null, "t2"));
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(screen.getByText(/These values are partial/)).toBeTruthy();
  expect(sizeRow("Objects")).toBe("2");
  expect(sizeTokens()).toEqual([undefined, "t1"]);
});

it("continues the size of a folder at the last token after an error", async () => {
  let failed = false;
  answers["s3.folderSize"] = ({ continuationToken }) => {
    if (!continuationToken) return sizePart(2, 1024, null, "t1");
    if (failed) return sizePart(1, 1024, null);
    failed = true;
    throw new Error("SlowDown");
  };
  show();
  await calculateSize("data");
  const message = await screen.findByText(/SlowDown/);
  expect(message.closest(".error-banner")).toBeTruthy();
  expect(screen.getByText(/These values are partial/)).toBeTruthy();
  expect(sizeRow("Objects")).toBe("2");
  fireEvent.click(screen.getByText("Continue"));
  await waitFor(() => expect(sizeRow("Objects")).toBe("3"));
  expect(screen.queryByText(/SlowDown/)).toBeNull();
  expect(sizeTokens()).toEqual([undefined, "t1", "t1"]);
});

it("continues a stopped size calculation and does not count a late answer twice", async () => {
  const waiting = holdSizeAnswers();
  answers["s3.list"] = () => page([folder("data/")], []);
  show();
  await calculateSize("data");
  waiting[0](sizePart(2, 10, null, "t1"));
  await waitFor(() => expect(waiting).toHaveLength(2));
  fireEvent.click(screen.getByText("Stop"));
  fireEvent.click(screen.getByText("Continue"));
  await waitFor(() => expect(waiting).toHaveLength(3));
  waiting[1](sizePart(3, 10, null, null));
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(sizeRow("Objects")).toBe("2");
  waiting[2](sizePart(3, 10, null, null));
  await waitFor(() => expect(sizeRow("Objects")).toBe("5"));
  expect(sizeTokens()).toEqual([undefined, "t1", "t1"]);
});

it("stops the size calculation when the selection changes or the view closes", async () => {
  const waiting = holdSizeAnswers();
  answers["s3.list"] = () => page([folder("data/"), folder("logs/")], []);
  const { unmount } = show();
  await calculateSize("data");
  await calculateSize("logs");
  waiting[0](sizePart(9, 9, null, "t1"));
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(sizeRow("Objects")).toBe("0");
  unmount();
  waiting[1](sizePart(9, 9, null, "t1"));
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(callsOf("s3.folderSize").map((p) => p.prefix)).toEqual(["data/", "logs/"]);
});

const AZURE_ROOT = "abfss://box@acct.dfs.core.windows.net";
const azure = { id: "a", name: "a", type: "azure", authType: "basic", username: "acct", azure: { container: "box" } } as Connection;

/** The Azure methods give the same answers as the S3 methods. */
function showAzure(change: Partial<Connection> = {}) {
  const connection = { ...azure, ...change };
  setState("connections", [connection]);
  call.mockImplementation(async (method: string, params: Params) => answers[method.replace("azure.", "s3.")](params));
  render(() => <><ObjectStoreView conn={connection} tabKey="conn:a" /><DialogHost /></>);
}

it("shows an Azure container with its own methods, URI and names", async () => {
  showAzure();
  fireEvent.click(await screen.findByText("a.txt"));
  await screen.findByText("hello");
  screen.getByText("Access tier");
  fireEvent.click(screen.getByText("Copy ABFS URI"));
  expect(copyText).toHaveBeenCalledWith(`${AZURE_ROOT}/a.txt`);
  fireEvent.input(pathInput(), { target: { value: `${AZURE_ROOT}/logs` } });
  fireEvent.keyDown(pathInput(), { key: "Enter" });
  await screen.findByText("inner.txt");
  expect(callsOf("azure.list").at(-1)).toMatchObject({ container: "box", username: "acct", prefix: "logs/" });
  expect(call.mock.calls.every(([method]) => method.startsWith("azure."))).toBe(true);
});

it("uploads a chosen folder to the open folder after a confirmation", async () => {
  setState("connections", [conn]);
  open.mockResolvedValue("/tmp/out");
  answers["transfer.localFiles"] = () =>
    ({ folder: true, folders: [["x"]], files: [{ path: "/tmp/out/x/a", relativePath: ["x", "a"], size: 5 }], skipped: 0 });
  answers["s3.upload"] = () => ({ bytes: 5 });
  showWithMenus();
  fireEvent.dblClick(await screen.findByText("data"));
  await screen.findByText("inner.txt");
  answers["s3.list"] = () => page([], []);
  fireEvent.click(screen.getByText("Upload"));
  fireEvent.click(screen.getByText("Folder…"));
  await screen.findByText('Upload the folder "out"?');
  expect(open).toHaveBeenCalledWith({ directory: true });
  fireEvent.click(screen.getByText("Upload", { selector: ".modal button" }));
  await waitFor(() => expect(callsOf("s3.upload").map((p) => [p.key, p.source])).toEqual([["data/out/x/a", "/tmp/out/x/a"]]));
});

it("uploads files to the open Azure folder", async () => {
  answers["s3.upload"] = () => ({ bytes: 5 });
  open.mockResolvedValue(["/tmp/new.txt"]);
  showAzure();
  fireEvent.dblClick(await screen.findByText("data"));
  expect(dropTargetOf(await screen.findByText("inner.txt"))).toEqual({ kind: "azure", connId: "a", path: "data/" });
  fireEvent.click(screen.getByText("Upload"));
  fireEvent.click(screen.getByText("Files…"));
  await waitFor(() => expect(callsOf("azure.upload")).toEqual([
    expect.objectContaining({ container: "box", key: "data/new.txt", source: "/tmp/new.txt", overwrite: false }),
  ]));
});

it("makes the ABFS URI from the endpoint of a national cloud", async () => {
  showAzure({ azure: { container: "box", endpoint: "https://acct.blob.core.chinacloudapi.cn" } });
  fireEvent.click(await screen.findByText("a.txt"));
  await screen.findByText("abfss://box@acct.dfs.core.chinacloudapi.cn/a.txt");
});

async function chooseForAll(action: string) {
  const row = await screen.findByText("data", { selector: "td" });
  fireEvent.click(row);
  fireEvent.keyDown(row.closest("table")!, { key: "a", metaKey: true });
  fireEvent.contextMenu(row);
  fireEvent.click(await screen.findByText(action));
}

it("offers the actions for several objects and folders, and copies their URIs and keys", async () => {
  showWithMenus();
  await chooseForAll("Copy S3 URIs");
  await chooseForAll("Copy Keys");
  expect(copyText.mock.calls).toEqual([
    ["s3://b/data/\ns3://b/a.txt\ns3://b/t.csv\ns3://b/empty.txt"], ["data/\na.txt\nt.csv\nempty.txt"]]);
  await screen.findByText("4 items selected");
  expect(screen.getByText("3 files, 10 B")).toBeTruthy();
  fireEvent.contextMenu(screen.getByText("data", { selector: "td" }));
  expect([...document.querySelectorAll("[role=menuitem]")].map((el) => el.textContent))
    .toEqual(["Download 4 Items…", "Copy S3 URIs", "Copy Keys", "Delete 4 Items…"]);
});

it("downloads several objects and folders to one folder", async () => {
  open.mockResolvedValue("/tmp");
  answers["transfer.createFolder"] = () => ({});
  showWithMenus();
  await chooseForAll("Download 4 Items…");
  await waitFor(() => expect(messages().map((m) => m.text)).toEqual(["Saved 4 files (20 B) to /tmp"]));
  expect(callsOf("s3.download").map((p) => [p.key, p.relativePath])).toEqual([
    ["a.txt", ["a.txt"]], ["t.csv", ["t.csv"]], ["empty.txt", ["empty.txt"]], ["data/inner.txt", ["data", "inner.txt"]]]);
});

it("deletes several objects and folders only after a confirmation", async () => {
  answers["s3.deleteFolder"] = () => ({ deleted: 3 });
  answers["s3.delete"] = () => ({});
  togglePin("c", "data/raw/");
  showWithMenus();
  await chooseForAll("Delete 4 Items…");
  await screen.findByText("Delete 4 items?");
  screen.getByText(/The app deletes this selection from the bucket b\. .* The delete of a folder deletes all objects whose key starts with its path\./);
  expect(callsOf("s3.deleteFolder")).toEqual([]);
  confirmDelete();
  await waitFor(() => expect(messages().map((m) => m.text)).toEqual(["Deleted 4 items"]));
  expect(pinnedFolders("c")).toEqual([]);
  expect(callsOf("s3.deleteFolder").map((p) => p.prefix)).toEqual(["data/"]);
  expect(callsOf("s3.delete").map((p) => p.key)).toEqual(["a.txt", "t.csv", "empty.txt"]);
  await waitFor(() => expect(callsOf("s3.list")).toHaveLength(2));
});

it("keeps the pin of a folder after the delete of several objects, one with the name of the folder", async () => {
  answers["s3.list"] = () => page([], [object("data"), object("a.txt")]);
  answers["s3.delete"] = () => ({});
  togglePin("c", "data/");
  showWithMenus();
  await screen.findByText("data");
  fireEvent.keyDown(document.querySelector("table.data")!, { key: "a", metaKey: true });
  fireEvent.contextMenu(screen.getByText("data"));
  fireEvent.click(await screen.findByText("Delete 2 Items…"));
  await screen.findByText("Delete 2 items?");
  confirmDelete();
  await waitFor(() => expect(messages().map((m) => m.text)).toEqual(["Deleted 2 items"]));
  expect(pinnedFolders("c")).toEqual(["data/"]);
});

it("closes the folder and the selection of the old bucket after an edit, not after a rename", async () => {
  const [current, setCurrent] = createSignal(conn);
  const { container } = render(() => <ObjectStoreView conn={current()} tabKey="conn:c" />);
  await screen.findByText("a.txt");
  fireEvent.input(pathInput(), { target: { value: "data/" } });
  fireEvent.keyDown(pathInput(), { key: "Enter" });
  fireEvent.click(await screen.findByText("inner.txt"));
  const selectedRows = () => container.querySelectorAll(".row.selected").length;

  setCurrent({ ...conn, name: "renamed" });
  expect([pathInput().value, selectedRows()]).toEqual(["data/", 1]);

  call.mockClear();
  setCurrent({ ...conn, s3: { bucket: "other", region: "r" } });
  await screen.findByText("a.txt");
  expect([pathInput().value, selectedRows()]).toEqual(["", 0]);
  expect(callsOf("s3.list").map(({ prefix }) => prefix)).toEqual([""]);
});

it("opens the pane of a clicked folder only after the time of a double-click", async () => {
  show();
  const row = () => screen.getByText("data", { selector: "td" }).closest("tr")!;
  const pane = () => screen.queryByTitle("Close details");
  await screen.findByText("data", { selector: "td" });
  vi.useFakeTimers();
  try {
    fireEvent.click(row());
    expect(row().classList).toContain("selected");
    expect(pane()).toBeNull();
    vi.advanceTimersByTime(DOUBLE_CLICK_MS);
    expect(pane()).not.toBeNull();
    fireEvent.click(pane()!);
    expect(pane()).toBeNull();
    fireEvent.keyDown(document.querySelector("table.data")!, { key: "ArrowDown" });
    expect(pane()).not.toBeNull();
    fireEvent.click(pane()!);
    fireEvent.click(row());
    fireEvent.click(row());
    fireEvent.dblClick(row());
    vi.advanceTimersByTime(DOUBLE_CLICK_MS);
    expect(pathInput().value).toBe("data/");
    expect(pane()).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it("pins the prefix of the open folder and of a folder in the list", async () => {
  showWithMenus();
  fireEvent.contextMenu(await screen.findByText("data"));
  fireEvent.click(screen.getByText("Pin Folder"));
  expect(pinnedFolders("c")).toEqual(["data/"]);
  expect((screen.getByTitle("Pin this folder") as HTMLButtonElement).disabled).toBe(true);

  openFolder(conn, "data/2024/");
  fireEvent.click(await screen.findByTitle("Pin this folder"));
  expect(pinnedFolders("c")).toEqual(["data/", "data/2024/"]);
});

it("reads the open preview again on a refresh", async () => {
  show();
  fireEvent.click(await screen.findByText("a.txt"));
  await screen.findByText("hello");
  answers["s3.read"] = () => ({ offset: 0, bytes: 5, binary: false, text: "later" });
  requestRefresh("conn:c");
  await screen.findByText("later");
});

it("changes nothing when the user keeps a name with a space at its end, and sends a changed name composed and trimmed", async () => {
  answers["s3.list"] = () => page([], [object("a.txt ")]);
  answers["s3.rename"] = () => ({});
  showWithMenus();
  const openRename = async () => {
    fireEvent.contextMenu(await screen.findByText("a.txt", { selector: "td" }));
    fireEvent.click(await screen.findByText("Rename…"));
  };
  const accept = () => fireEvent.click(screen.getByText("Rename", { selector: ".modal button" }));
  await openRename();
  accept();
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(callsOf("s3.rename")).toEqual([]);
  await openRename();
  fireEvent.input(screen.getByPlaceholderText("Name"), { target: { value: " cafe\u0301 " } });
  accept();
  await waitFor(() => expect(callsOf("s3.rename")).toEqual([expect.objectContaining({ key: "a.txt ", destination: "caf\u00e9" })]));
});

it("creates a folder with a composed name", async () => {
  answers["s3.mkdir"] = () => ({});
  showWithMenus();
  fireEvent.click(await screen.findByText("New folder"));
  fireEvent.input(await screen.findByPlaceholderText("Name"), { target: { value: "cafe\u0301" } });
  fireEvent.click(screen.getByText("Create", { selector: ".modal button" }));
  await waitFor(() => expect(callsOf("s3.mkdir")).toEqual([expect.objectContaining({ key: "caf\u00e9/" })]));
});

const enterPath = (text: string) => {
  fireEvent.input(pathInput(), { target: { value: text } });
  fireEvent.keyDown(pathInput(), { key: "Enter" });
};

it("opens the folder of an object and selects the object for the address of an object", async () => {
  answers["s3.list"] = ({ prefix }) => page([], prefix === "sales/" ? [object("sales/a.csv"), object("sales/b.csv")] : []);
  const { container } = show();
  enterPath("s3://b/sales/a.csv");
  await screen.findByText("b.csv");
  expect(pathInput().value).toBe("sales/");
  await waitFor(() => expect(container.querySelector(".row.selected")?.textContent).toContain("a.csv"));
});

it("finds the object of an address on a later page of its folder", async () => {
  answers["s3.list"] = ({ prefix, startsWith }) => {
    if (prefix !== "sales/") return page([], []);
    return startsWith === "z.csv" ? page([], [object("sales/z.csv")]) : page([], [object("sales/a.csv")], "next");
  };
  const { container } = show();
  enterPath("sales/z.csv");
  await waitFor(() => expect(container.querySelector(".row.selected")?.textContent).toContain("z.csv"));
  expect(screen.getByText(/only the names that start with "z.csv"/)).toBeTruthy();
});

it("keeps an empty folder open when no object has its address", async () => {
  answers["s3.list"] = () => page([], []);
  show();
  enterPath("sales/none");
  await waitFor(() => expect(callsOf("s3.list").map((p) => p.prefix)).toContain("sales/"));
  await screen.findByText("This folder is empty");
  expect(pathInput().value).toBe("sales/none/");
});

it("opens the folder of a Hadoop address, and refuses the address of a different bucket", async () => {
  show();
  enterPath("s3a://b/data");
  expect(pathInput().value).toBe("data/");
  enterPath("s3a://other/data");
  expect(messages()[0].text).toContain("s3a://other/data");
  expect(pathInput().value).toBe("s3a://other/data");
  await screen.findByText("inner.txt");
});

it("selects the object when a different view asks to open the address of an object", async () => {
  answers["s3.list"] = ({ prefix }) => page([], prefix === "sales/" ? [object("sales/a.csv")] : []);
  openFolder(conn, "sales/a.csv/");
  const { container } = show();
  await waitFor(() => expect(container.querySelector(".row.selected")?.textContent).toContain("a.csv"));
});

it("shows the current path again after Escape in the path field", async () => {
  show();
  enterPath("data/");
  fireEvent.input(pathInput(), { target: { value: "s3a://other/x" } });
  fireEvent.keyDown(pathInput(), { key: "Escape" });
  expect(pathInput().value).toBe("data/");
});
