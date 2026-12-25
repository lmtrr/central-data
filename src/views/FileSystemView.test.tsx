// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { DOUBLE_CLICK_MS } from "../components/heldPane";
import type { Connection } from "../connections/types";
import { fallbackMenu, setFallbackMenu } from "../contextmenu";
import { pinnedFolders } from "../pinnedFolders";
import { requestRefresh } from "../refresh";
import { setState } from "../store";
import { openFolder } from "../viewRequests";
import FileSystemView from "./FileSystemView";
import { queryClient } from "./spark/query";

const call = vi.hoisted(() => vi.fn());
vi.mock("../sidecar", () => ({ callSidecar: call }));

const conn = { id: "h", name: "h", type: "hdfs", url: "http://nn:9870" } as Connection;
const file = (name: string) => ({ pathSuffix: name, path: `/${name}`, type: "FILE", length: 5 });
const answers: Record<string, unknown> = {
  "hdfs.list": [file("a.json"), file("b.parquet"), file("c.log")],
  "hdfs.read": { bytes: 5, binary: false, text: "hello" },
  "hdfs.preview": { schema: [{ name: "id" }], rows: [["row-1"]] },
};
const pathsOf = (method: string) => call.mock.calls.filter(([m]) => m === method).map(([, params]) => params.path);

afterEach(() => { cleanup(); queryClient.clear(); vi.clearAllMocks(); setFallbackMenu(null); setState({ settings: {} }); });

it("opens a JSON file as text and reads its rows only after the switch", async () => {
  call.mockImplementation(async (method: string) => answers[method]);
  render(() => <FileSystemView conn={conn} service="hdfs" tabKey="conn:h" />);
  fireEvent.click(await screen.findByText("a.json"));
  await screen.findByText("hello");
  expect(pathsOf("hdfs.preview")).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Table" }));
  await screen.findByText("row-1");
  expect(pathsOf("hdfs.preview")).toEqual(["/a.json"]);
  expect(pathsOf("hdfs.read")).toEqual(["/a.json"]);
});

it("shows the switch only for a file that can be text and a table", async () => {
  call.mockImplementation(async (method: string) => answers[method]);
  render(() => <FileSystemView conn={conn} service="hdfs" tabKey="conn:h" />);
  fireEvent.click(await screen.findByText("b.parquet"));
  await screen.findByText("row-1");
  expect(screen.queryByRole("button", { name: "Text" })).toBeNull();
  fireEvent.click(screen.getByText("c.log"));
  await screen.findByText("hello");
  expect(screen.queryByRole("button", { name: "Table" })).toBeNull();
});

it("tells that a table preview is partial, and reads more rows on request", async () => {
  const total = 700;
  const larger = Promise.withResolvers<void>();
  call.mockImplementation(async (method: string, params: { limit: number }) => {
    if (method !== "hdfs.preview") return answers[method];
    if (params.limit > 200) await larger.promise;
    return { schema: [{ name: "id" }], rows: Array.from({ length: Math.min(total, params.limit) }, (_, i) => [`row-${i}`]) };
  });
  render(() => <FileSystemView conn={conn} service="hdfs" tabKey="conn:h" />);
  fireEvent.click(await screen.findByText("b.parquet"));
  await screen.findByText("The first 200 rows are shown.");
  fireEvent.click(screen.getByText("Show more"));
  expect(screen.getByText("row-0")).toBeTruthy();
  larger.resolve();
  await waitFor(() => expect(screen.queryByText(/rows are shown/)).toBeNull());
  expect(call.mock.calls.filter(([m]) => m === "hdfs.preview").map(([, p]) => p.limit)).toEqual([200, 1000]);
});

it("closes the folder and the selection of the old server after an edit of the address, not after a rename", async () => {
  const home: Record<string, string> = { "old-host": "/home/old", "new-host": "/home/new" };
  call.mockImplementation(async (method: string, params: { sshHost: string; path: string }) =>
    method === "sftp.home" ? { path: home[params.sshHost] }
      : method === "sftp.list" ? [{ ...file("a.log"), path: `${params.path}/a.log` }] : answers["hdfs.read"]);
  const sftp = { id: "s", name: "s", type: "sftp", authType: "none", sftp: { sshHost: "old-host" } } as Connection;
  const [current, setCurrent] = createSignal(sftp);
  const { container } = render(() => <FileSystemView conn={current()} service="sftp" tabKey="conn:s" />);
  const path = () => container.querySelector<HTMLInputElement>(".hdfs-path")!.value;
  const selectedRows = () => container.querySelectorAll(".row.selected").length;
  fireEvent.click(await screen.findByText("a.log"));
  expect(selectedRows()).toBe(1);

  setCurrent({ ...sftp, name: "renamed" });
  expect([path(), selectedRows()]).toEqual(["/home/old", 1]);

  call.mockClear();
  setCurrent({ ...sftp, sftp: { sshHost: "new-host" } });
  await waitFor(() => expect(path()).toBe("/home/new"));
  await screen.findByText("a.log");
  expect(selectedRows()).toBe(0);
  expect(pathsOf("sftp.list")).toEqual(["/home/new"]);
});

it("shows an icon for a folder and for the kind of each file", async () => {
  const folder = { ...file("tables"), type: "DIRECTORY" };
  call.mockImplementation(async (method: string) => (method === "hdfs.list" ? [folder, file("b.parquet"), file("c.log")] : answers[method]));
  render(() => <FileSystemView conn={conn} service="hdfs" tabKey="conn:h" />);
  const iconOf = async (name: string) => (await screen.findByText(name)).querySelector("svg")!.classList;
  expect(await iconOf("tables")).toContain("lucide-folder");
  expect(await iconOf("b.parquet")).toContain("lucide-file-spreadsheet");
  expect(await iconOf("c.log")).toContain("lucide-file-text");
});

it("marks the permission of an item that has an access list", async () => {
  const items = [{ ...file("a.csv"), permission: "674", aclBit: true }, { ...file("b.csv"), permission: "640", aclBit: false }];
  call.mockImplementation(async (method: string) => (method === "hdfs.list" ? items : answers[method]));
  render(() => <FileSystemView conn={conn} service="hdfs" tabKey="conn:h" />);
  await screen.findByText("674+");
  expect(screen.getByText("640")).toBeTruthy();
});

it("opens the pane of a clicked folder only after the time of a double-click", async () => {
  call.mockImplementation(async (method: string) => (method === "hdfs.list"
    ? [{ pathSuffix: "raw", path: "/raw", type: "DIRECTORY", length: 0 }, file("a.json")] : answers[method]));
  render(() => <FileSystemView conn={conn} service="hdfs" tabKey="conn:h" />);
  const row = () => screen.getByText("raw", { selector: "td" }).closest("tr")!;
  const pane = () => screen.queryByTitle("Close details");
  await screen.findByText("raw", { selector: "td" });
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
    expect(document.querySelector<HTMLInputElement>(".hdfs-path")!.value).toBe("/raw");
    expect(pane()).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it("pins and unpins the open folder, not the typed path", async () => {
  call.mockResolvedValue([]);
  render(() => <FileSystemView conn={conn} service="hdfs" tabKey="conn:h" />);
  const path = screen.getByLabelText("Path");
  expect((screen.getByTitle("Pin this folder") as HTMLButtonElement).disabled).toBe(true);
  fireEvent.input(path, { target: { value: "/data/raw/" } });
  fireEvent.keyDown(path, { key: "Enter" });
  fireEvent.input(path, { target: { value: "/other" } });

  fireEvent.click(screen.getByTitle("Pin this folder"));
  expect(pinnedFolders("h")).toEqual(["/data/raw"]);
  const unpin = screen.getByTitle("Unpin this folder");
  expect(unpin.getAttribute("aria-pressed")).toBe("true");

  fireEvent.click(unpin);
  expect(pinnedFolders("h")).toEqual([]);
});

it("does not open the path with the Enter key that ends a text composition", () => {
  call.mockResolvedValue([]);
  render(() => <FileSystemView conn={conn} service="hdfs" tabKey="conn:h" />);
  const path = screen.getByLabelText("Path");
  const listed = () => call.mock.calls.filter(([, params]) => (params as { path?: string }).path === "/data");
  fireEvent.input(path, { target: { value: "/data" } });
  fireEvent.keyDown(path, { key: "Enter", isComposing: true });
  expect(listed()).toHaveLength(0);
  fireEvent.keyDown(path, { key: "Enter" });
  expect(listed()).toHaveLength(1);
});

it("does not pin a folder before the server tells the home folder", () => {
  call.mockReturnValue(new Promise(() => {}));
  const sftp = { id: "s", name: "s", type: "sftp", authType: "none", sftp: { sshHost: "host" } } as Connection;
  render(() => <FileSystemView conn={sftp} service="sftp" tabKey="conn:s" />);
  expect((screen.getByTitle("Pin this folder") as HTMLButtonElement).disabled).toBe(true);
});

it("pins and unpins a folder from its menu, and has no pin item for a file", async () => {
  call.mockResolvedValue([{ ...file("raw"), type: "DIRECTORY" }, file("a.json")]);
  render(() => <FileSystemView conn={conn} service="hdfs" tabKey="conn:h" />);
  const menuItem = async (name: string, label: string) => {
    fireEvent.contextMenu(await screen.findByText(name, { selector: "td" }));
    return fallbackMenu()!.items.find((item) => item.label === label);
  };
  (await menuItem("raw", "Pin Folder"))!.onClick!();
  expect(pinnedFolders("h")).toEqual(["/raw"]);
  (await menuItem("raw", "Unpin Folder"))!.onClick!();
  expect(pinnedFolders("h")).toEqual([]);
  expect(await menuItem("a.json", "Pin Folder")).toBeUndefined();
});

it("shows the text of a log file without its color codes", async () => {
  call.mockImplementation(async (method: string) =>
    method === "hdfs.read" ? { bytes: 5, binary: false, text: "\x1b[31mERROR\x1b[0m bad" } : answers[method]);
  render(() => <FileSystemView conn={conn} service="hdfs" tabKey="conn:h" />);
  fireEvent.click(await screen.findByText("c.log"));
  await screen.findByText("ERROR bad");
});

it("tells that a text file is empty", async () => {
  call.mockImplementation(async (method: string) =>
    method === "hdfs.read" ? { bytes: 0, binary: false, text: "" } : answers[method]);
  render(() => <FileSystemView conn={conn} service="hdfs" tabKey="conn:h" />);
  fireEvent.click(await screen.findByText("c.log"));
  await screen.findByText("This file is empty.");
});

it("reads the open table preview again on a refresh", async () => {
  let row = "row-1";
  call.mockImplementation(async (method: string) =>
    (method === "hdfs.preview" ? { schema: [{ name: "id" }], rows: [[row]] } : answers[method]));
  render(() => <FileSystemView conn={conn} service="hdfs" tabKey="conn:h" />);
  fireEvent.click(await screen.findByText("b.parquet"));
  await screen.findByText("row-1");
  row = "row-2";
  requestRefresh("conn:h");
  await screen.findByText("row-2");
});

it("removes the other parts of a text on a refresh, also when the first part is the same", async () => {
  call.mockImplementation(async (method: string, params: { offset?: number }) => {
    if (method === "hdfs.list") return [{ ...file("c.log"), length: 10 }];
    return { bytes: 5, binary: false, text: params.offset ? "-more" : "start" };
  });
  render(() => <FileSystemView conn={conn} service="hdfs" tabKey="conn:h" />);
  fireEvent.click(await screen.findByText("c.log"));
  fireEvent.click(await screen.findByText("Show more"));
  await screen.findByText("start-more");
  requestRefresh("conn:h");
  await screen.findByText("start");
});

const enterPath = (text: string) => {
  fireEvent.input(screen.getByLabelText("Path"), { target: { value: text } });
  fireEvent.keyDown(screen.getByLabelText("Path"), { key: "Enter" });
};

it.each([
  ["lists the file itself", async () => [{ ...file(""), path: "/data/a.csv" }]],
  ["refuses the list of a file", async () => { throw new Error("no such file or folder."); }],
])("opens the folder of a file and selects the file for the address of a file, if the server %s", async (_case, listFile) => {
  const inData = (name: string) => ({ ...file(name), path: `/data/${name}` });
  call.mockImplementation(async (method: string, { path }: { path: string }) => {
    if (method !== "hdfs.list") return answers[method];
    return path === "/data/a.csv" ? listFile() : path === "/data" ? [inData("a.csv"), inData("b.csv")] : [];
  });
  const { container } = render(() => <FileSystemView conn={conn} service="hdfs" tabKey="conn:h" />);
  await waitFor(() => expect(screen.queryByText(/Loading/)).toBeNull());
  enterPath("/data/a.csv");
  await screen.findByText("b.csv");
  expect((screen.getByLabelText("Path") as HTMLInputElement).value).toBe("/data");
  await waitFor(() => expect(container.querySelector(".row.selected")?.textContent).toContain("a.csv"));
});

it("keeps the address and shows the error when no file has the address", async () => {
  call.mockImplementation(async (_method: string, { path }: { path: string }) => {
    if (path === "/data/x") throw new Error("no such file or folder.");
    return [];
  });
  render(() => <FileSystemView conn={conn} service="hdfs" tabKey="conn:h" />);
  await waitFor(() => expect(screen.queryByText(/Loading/)).toBeNull());
  enterPath("/data/x");
  await waitFor(() => expect(pathsOf("hdfs.list")).toContain("/data"), { timeout: 3000 });
  await screen.findByText(/no such file or folder/);
  expect((screen.getByLabelText("Path") as HTMLInputElement).value).toBe("/data/x");
});

it("opens the folder of a full HDFS address", async () => {
  call.mockResolvedValue([]);
  render(() => <FileSystemView conn={conn} service="hdfs" tabKey="conn:h" />);
  enterPath("hdfs://nn:8020/warehouse/orders");
  await waitFor(() => expect(pathsOf("hdfs.list")).toContain("/warehouse/orders"));
});

it("finds a file whose name has a different Unicode form than the typed address", async () => {
  const path = "/data/Đổi.csv".normalize("NFD");
  call.mockImplementation(async (method: string, params: { path: string }) => {
    if (method !== "hdfs.list") return answers[method];
    if (params.path === "/data") return [{ ...file(""), pathSuffix: "Đổi.csv".normalize("NFD"), path }];
    throw new Error("no such file or folder.");
  });
  const { container } = render(() => <FileSystemView conn={conn} service="hdfs" tabKey="conn:h" />);
  enterPath("/data/Đổi.csv".normalize("NFC"));
  await waitFor(() => expect(container.querySelector(".row.selected")).toBeTruthy());
});

it("selects the file when a different view asks to open the address of a file", async () => {
  call.mockImplementation(async (method: string, { path }: { path: string }) =>
    method !== "hdfs.list" ? answers[method] : path === "/a.json" ? [{ ...file(""), path }] : [file("a.json")]);
  openFolder(conn, "/a.json");
  const { container } = render(() => <FileSystemView conn={conn} service="hdfs" tabKey="conn:h" />);
  await waitFor(() => expect(container.querySelector(".row.selected")?.textContent).toContain("a.json"));
});

it("shows the current path again after Escape in the path field", () => {
  call.mockResolvedValue([]);
  render(() => <FileSystemView conn={conn} service="hdfs" tabKey="conn:h" />);
  const field = screen.getByLabelText("Path") as HTMLInputElement;
  enterPath("/data");
  fireEvent.input(field, { target: { value: "/dat" } });
  fireEvent.keyDown(field, { key: "Escape" });
  expect(field.value).toBe("/data");
});
