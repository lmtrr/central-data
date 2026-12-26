// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import DialogHost from "../components/DialogHost";
import PopupMenu from "../components/PopupMenu";
import type { Connection } from "../connections/types";
import { fallbackMenu, setFallbackMenu } from "../contextmenu";
import { clearMessages, messages } from "../status";
import { setState, state } from "../store";
import { pendingAppSelection, requestAppSelection } from "../viewRequests";
import FileSystemView from "./FileSystemView";
import { queryClient } from "./spark/query";
import YarnLogs from "./yarn/YarnLogs";
import YarnView from "./YarnView";

const call = vi.hoisted(() => vi.fn());
const openUrl = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl }));
vi.mock("../sidecar", () => ({ callSidecar: call }));

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  setFallbackMenu(null);
  queryClient.clear();
  clearMessages();
  setState({ connections: [], tabs: [], activeTab: null });
  call.mockReset();
});

const conn = { id: "c", name: "c", type: "hdfs", url: "http://localhost", authType: "none" } as Connection;
const calls = (method: string) => call.mock.calls.filter(([m]) => m === method).map(([, params]) => params);

function answer(results: Record<string, unknown>) {
  call.mockImplementation(async (method: string) => results[method] ?? {});
}

function Menu() {
  return <>{fallbackMenu() && <PopupMenu {...fallbackMenu()!} onClose={() => setFallbackMenu(null)} />}</>;
}

function openHdfs(entry: object) {
  answer({ "hdfs.list": [entry], "hdfs.read": { bytes: 4, binary: false, text: "abcd" } });
  render(() => <><FileSystemView conn={conn} service="hdfs" tabKey="conn:c" /><DialogHost /><Menu /></>);
}

const folder = { pathSuffix: "old", path: "/old", type: "DIRECTORY", length: 0 };

it("deletes an HDFS folder with its content only after a confirmation", async () => {
  openHdfs(folder);
  fireEvent.contextMenu(await screen.findByText("old"));
  fireEvent.click(await screen.findByText("Delete…"));
  await screen.findByText('Delete "old"?');
  expect(calls("hdfs.delete")).toEqual([]);
  fireEvent.click(screen.getByText("Delete", { selector: ".modal button" }));
  await waitFor(() => expect(calls("hdfs.delete")).toEqual([expect.objectContaining({ path: "/old", recursive: true })]));
  await waitFor(() => expect(calls("hdfs.list")).toHaveLength(2));
});

it("creates an HDFS folder in the open folder and refuses a path as its name", async () => {
  openHdfs(folder);
  fireEvent.click(await screen.findByText("New folder"));
  const input = await screen.findByPlaceholderText("Name");
  for (const name of ["", ".", "a/b"]) {
    fireEvent.input(input, { target: { value: name } });
    fireEvent.click(screen.getByText("Create"));
    expect(screen.getByRole("alert").textContent).toBe("A name cannot be empty and cannot contain / or :");
  }
  fireEvent.input(input, { target: { value: "new" } });
  fireEvent.click(screen.getByText("Create"));
  await waitFor(() => expect(calls("hdfs.mkdir")).toEqual([expect.objectContaining({ path: "/new" })]));
});

it("closes the rename dialog and does nothing when the name of an HDFS item does not change", async () => {
  openHdfs(folder);
  fireEvent.contextMenu(await screen.findByText("old"));
  fireEvent.click(await screen.findByText("Rename…"));
  await screen.findByPlaceholderText("Name");
  fireEvent.click(screen.getByText("Rename", { selector: ".modal button" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(calls("hdfs.rename")).toEqual([]);
});

it("changes the permission of an HDFS item and refuses a value that is not octal", async () => {
  openHdfs({ ...folder, permission: "755" });
  const enter = async (permission: string) => {
    fireEvent.input(await screen.findByPlaceholderText("Permission"), { target: { value: permission } });
    fireEvent.click(screen.getByText("Change"));
  };
  const openDialog = async () => {
    fireEvent.contextMenu(await screen.findByText("old", { selector: "td" }));
    fireEvent.click(await screen.findByText("Change Permission…"));
  };
  await openDialog();
  await enter("rwx");
  expect(screen.getByRole("alert").textContent).toMatch(/^A permission has three octal digits/);
  await enter("755");
  expect(screen.queryByRole("alertdialog")).toBeNull();
  await openDialog();
  await enter("750");
  await waitFor(() => expect(calls("hdfs.setPermission")).toEqual([expect.objectContaining({ path: "/old", permission: "750" })]));
});

it("reads the next part of an HDFS text file on request", async () => {
  openHdfs({ pathSuffix: "a.log", path: "/a.log", type: "FILE", length: 8 });
  fireEvent.click(await screen.findByText("a.log"));
  fireEvent.click(await screen.findByText("Show more"));
  await waitFor(() => expect(document.querySelector(".hdfs-text")?.textContent).toBe("abcdabcd"));
  expect(calls("hdfs.read")[1]).toMatchObject({ path: "/a.log", offset: 4 });
  expect(screen.queryByText("Show more")).toBeNull();
});

it("shows a gzip text file and a compressed CSV table from HDFS", async () => {
  const file = (name: string) => ({ pathSuffix: name, path: `/${name}`, type: "FILE", length: 5e6 });
  answer({
    "hdfs.list": [file("a.log.gz"), file("t.csv.gz")],
    "hdfs.read": { bytes: 4, binary: false, text: "abcd", truncated: true },
    "hdfs.preview": { schema: [{ name: "id" }], rows: [["row-1"]] },
  });
  render(() => <FileSystemView conn={conn} service="hdfs" tabKey="conn:c" />);
  fireEvent.click(await screen.findByText("a.log.gz"));
  await screen.findByText("The first 4 B of the decompressed file are shown. Download the file to see all of it.");
  expect(calls("hdfs.read")).toEqual([expect.objectContaining({ path: "/a.log.gz", gzip: true, length: 1048576 })]);
  expect(screen.queryByText("Show more")).toBeNull();
  fireEvent.click(screen.getByText("t.csv.gz"));
  await screen.findByText("row-1");
});

it("offers no next part of a compressed file that has no gzip name", async () => {
  answer({
    "hdfs.list": [{ pathSuffix: "a.log", path: "/a.log", type: "FILE", length: 5e6 }],
    "hdfs.read": { bytes: 4, binary: false, text: "abcd", truncated: true },
  });
  render(() => <FileSystemView conn={conn} service="hdfs" tabKey="conn:c" />);
  fireEvent.click(await screen.findByText("a.log"));
  await screen.findByText(/^The first 4 B of the decompressed file are shown/);
  expect(screen.queryByText("Show more")).toBeNull();
});

const app = (id: string, state: string, finalStatus: string) => ({ id, name: id, user: "ann", state, finalStatus, progress: 0, startedTime: 1, elapsedTime: 1 });

it("shows YARN applications by state and stops only an active one after a confirmation", async () => {
  answer({ "yarn.applications": [app("run", "RUNNING", "UNDEFINED"), app("bad", "FINISHED", "FAILED"), app("good", "FINISHED", "SUCCEEDED")] });
  render(() => <><YarnView conn={{ ...conn, type: "yarn" }} tabKey="conn:c" /><DialogHost /></>);
  const rows = () => [...document.querySelectorAll("tr[data-row]")].map((r) => r.getAttribute("data-row"));
  await waitFor(() => expect(rows()).toHaveLength(3));
  const pick = (state: string) => fireEvent.click(screen.getByText(state, { selector: ".segmented button" }));
  pick("Failed");
  expect(rows()).toEqual(["bad"]);
  fireEvent.click(document.querySelector("tr[data-row=bad]")!);
  expect(screen.queryByText("Stop")).toBeNull();
  pick("Active");
  expect(rows()).toEqual(["run"]);
  fireEvent.click(document.querySelector("tr[data-row=run]")!);
  fireEvent.click(await screen.findByText("Stop"));
  fireEvent.click(await screen.findByText("Stop application"));
  await waitFor(() => expect(calls("yarn.application.kill")).toEqual([expect.objectContaining({ appId: "run" })]));
});

it("reads the YARN applications again after a stop until the application ends", async () => {
  answer({ "yarn.applications": [app("run", "RUNNING", "UNDEFINED")] });
  render(() => <><YarnView conn={{ ...conn, type: "yarn" }} tabKey="conn:c" /><DialogHost /></>);
  const row = () => document.querySelector("tr[data-row=run]")!;
  await waitFor(() => expect(row()).not.toBeNull());
  fireEvent.click(row());
  fireEvent.click(await screen.findByText("Stop"));
  const button = await screen.findByText("Stop application");
  vi.useFakeTimers();
  fireEvent.click(button);
  await vi.advanceTimersByTimeAsync(100);
  expect(row().textContent).toContain("Running");
  answer({ "yarn.applications": [app("run", "KILLED", "KILLED")] });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(row().textContent).toContain("Killed");
  const reads = calls("yarn.applications").length;
  await vi.advanceTimersByTimeAsync(120_000);
  expect(calls("yarn.applications")).toHaveLength(reads);
});

it("reads the cluster numbers one more time when a stopped application ended at once", async () => {
  answer({ "yarn.applications": [app("run", "RUNNING", "UNDEFINED")] });
  render(() => <><YarnView conn={{ ...conn, type: "yarn" }} tabKey="conn:c" /><DialogHost /></>);
  const row = () => document.querySelector("tr[data-row=run]")!;
  await waitFor(() => expect(row()).not.toBeNull());
  fireEvent.click(row());
  fireEvent.click(await screen.findByText("Stop"));
  const button = await screen.findByText("Stop application");
  answer({ "yarn.applications": [app("run", "KILLED", "KILLED")] });
  vi.useFakeTimers();
  fireEvent.click(button);
  await vi.advanceTimersByTimeAsync(100);
  expect(row().textContent).toContain("Killed");
  const reads = calls("yarn.metrics").length;
  await vi.advanceTimersByTimeAsync(120_000);
  expect(calls("yarn.metrics")).toHaveLength(reads + 1);
});

it("reads the logs of a YARN application, also of its running containers", async () => {
  answer({
    "yarn.applications": [app("run", "RUNNING", "UNDEFINED")],
    "yarn.application.attempts": [
      { id: 1, appAttemptId: "try_1", containerId: "c_1", logsLink: "http://old:8042/x" },
      { id: 2, appAttemptId: "try_2", containerId: "c_2", logsLink: "//node:8042/x" },
    ],
    "yarn.containers": [{ id: "c_2" }, { id: "c_0007", nodeId: "other:1", logUrl: "https://other:8044/x" }],
    "yarn.log.files": { source: "NODE", files: [{ name: "launch.sh", size: 9 }, { name: "stderr", size: 0 }, { name: "syslog", size: 5 }] },
    "yarn.log": { start: 0, end: 5, total: 5, text: "hello" },
  });
  render(() => <YarnView conn={{ ...conn, type: "yarn", jobHistoryUrl: "http://history" }} tabKey="conn:c" />);
  await waitFor(() => expect(document.querySelector("tr[data-row=run]")).not.toBeNull());
  fireEvent.click(document.querySelector("tr[data-row=run]")!);
  fireEvent.click(await screen.findByText("Logs"));
  await screen.findByText("hello");
  expect(calls("yarn.containers")[0]).toMatchObject({ attemptId: "try_2" });
  expect(calls("yarn.log")[0]).toMatchObject({
    containerId: "c_2", nodeUrl: "http://node:8042", historyUrl: "http://history", source: "NODE", file: "syslog",
  });
  fireEvent.change(screen.getByLabelText("Container"), { target: { value: "c_0007" } });
  await waitFor(() => expect(calls("yarn.log").at(-1)).toMatchObject({ containerId: "c_0007", file: "syslog" }));
  fireEvent.change(screen.getByLabelText("Log file"), { target: { value: "launch.sh" } });
  await waitFor(() => expect(calls("yarn.log").at(-1)).toMatchObject({
    containerId: "c_0007", nodeUrl: "https://other:8044", nodeId: "other:1", logUser: "ann", file: "launch.sh",
  }));
  expect(screen.getByText("Container 7 on other:1")).toBeTruthy();
});

it("reads the containers of a YARN application again with Retry", async () => {
  let fail = true;
  call.mockImplementation(async (method: string) => {
    if (method === "yarn.application.attempts") return [{ id: 1, appAttemptId: "a1", containerId: "c_1", logsLink: "http://n:8042/x" }];
    if (method === "yarn.log.files") return { source: "NODE", files: [] };
    if (method !== "yarn.containers") return null;
    if (fail) throw "HTTP 500";
    return [];
  });
  queryClient.setQueryDefaults(["y"], { retry: false });
  render(() => <YarnLogs conn={() => ({ ...conn, id: "y", type: "yarn" })} appId="run" active />);
  await screen.findByText("HTTP 500");
  fail = false;
  fireEvent.click(screen.getByText("Retry"));
  await waitFor(() => expect(screen.queryByText("HTTP 500")).toBeNull());
});

it("shows a note, and no error, when YARN does not give the log files, and reads them again with Retry", async () => {
  let fail = true;
  call.mockImplementation(async (method: string) => {
    if (method === "yarn.application.attempts") return [{ id: 1, containerId: "c_1", logsLink: "http://n:8042/x" }];
    if (method === "yarn.log") return { start: 0, end: 5, total: 5, text: "hello" };
    if (fail) throw "-32010: The node did not give the logs. Reason: HTTP 401";
    return { source: "NODE", files: [{ name: "stderr", size: 5 }] };
  });
  queryClient.setQueryDefaults(["y"], { retry: false });
  const { container } = render(() => <YarnLogs conn={() => ({ ...conn, id: "y", type: "yarn" })} appId="run" active={false} />);
  const note = await screen.findByText("The node did not give the logs. Reason: HTTP 401");
  expect(note.closest(".console-note.info")).not.toBeNull();
  expect(container.querySelector(".error-banner")).toBeNull();
  fail = false;
  fireEvent.click(screen.getByText("Retry"));
  await screen.findByText("hello");
  expect(container.querySelector(".console-note")).toBeNull();
});

it("does not read the containers of a finished YARN application with Retry", async () => {
  let fail = true;
  call.mockImplementation(async (method: string) => {
    if (method === "yarn.application.attempts") return [{ id: 1, appAttemptId: "a1", containerId: "c_1", logsLink: "http://n:8042/x" }];
    if (method !== "yarn.log.files") throw "HTTP 404";
    if (fail) throw "HTTP 500";
    return { source: "NODE", files: [] };
  });
  queryClient.setQueryDefaults(["y"], { retry: false });
  render(() => <YarnLogs conn={() => ({ ...conn, id: "y", type: "yarn" })} appId="run" active={false} />);
  await screen.findByText("HTTP 500");
  fail = false;
  fireEvent.click(screen.getByText("Retry"));
  await waitFor(() => expect(screen.queryByText("HTTP 500")).toBeNull());
  expect(call.mock.calls.filter(([method]) => method === "yarn.containers")).toEqual([]);
});

it("opens the logs of a YARN application attempt", async () => {
  answer({
    "yarn.applications": [app("bad", "FINISHED", "FAILED")],
    "yarn.application.attempts": [{ id: 1, nodeId: "node:8041", startTime: 1, logsLink: "//node:8042/logs" }],
  });
  render(() => <YarnView conn={{ ...conn, type: "yarn" }} tabKey="conn:c" />);
  await waitFor(() => expect(document.querySelector("tr[data-row=bad]")).not.toBeNull());
  fireEvent.click(document.querySelector("tr[data-row=bad]")!);
  fireEvent.click(await screen.findByText("Attempts"));
  const link = await screen.findByText("Open logs");
  fireEvent.click(screen.getByText("node:8041"));
  expect(openUrl).not.toHaveBeenCalled();
  expect(link.closest("tr")!.classList).toContain("selected");
  fireEvent.click(link);
  expect(openUrl).toHaveBeenCalledWith("http://node:8042/logs");
});

const history = (id: string, enabled = true): Connection =>
  ({ id, name: `history ${id}`, type: "spark-history", url: `http://${id}`, authType: "none", enabled });

async function openYarnApp(applicationType: string, connections: Connection[]) {
  setState({ connections });
  answer({ "yarn.applications": [{ ...app("run", "RUNNING", "UNDEFINED"), applicationType }] });
  render(() => <YarnView conn={{ ...conn, type: "yarn" }} tabKey="conn:c" />);
  await waitFor(() => expect(document.querySelector("tr[data-row=run]")).not.toBeNull());
  fireEvent.click(document.querySelector("tr[data-row=run]")!);
  await screen.findByText("Stop");
}

it("opens a YARN application in the only enabled Spark History connection", async () => {
  await openYarnApp("Spark", [history("h1"), history("h2", false)]);
  fireEvent.click(screen.getByText("Open in Spark"));
  expect(state.activeTab).toBe("conn:h1");
  expect(pendingAppSelection("h1")).toBe("run");
});

it("lets the user choose between the Spark History connections", async () => {
  await openYarnApp("SPARK", [history("h1"), history("h2")]);
  fireEvent.click(screen.getByText("Open in Spark"));
  expect(state.activeTab).toBeNull();
  expect(screen.getByText("history h1")).toBeTruthy();
  fireEvent.click(screen.getByText("history h2"));
  expect(state.activeTab).toBe("conn:h2");
  expect(pendingAppSelection("h2")).toBe("run");
});

it.each([
  ["an application of another type", "MAPREDUCE", [history("h1")]],
  ["no enabled Spark History connection", "SPARK", [history("h1", false)]],
])("does not offer Spark for %s", async (_case, type, connections) => {
  await openYarnApp(type, connections);
  expect(screen.queryByText("Open in Spark")).toBeNull();
});

it("shows a requested YARN application also when the filters and the tab hide it", async () => {
  answer({ "yarn.applications": [app("run", "RUNNING", "UNDEFINED"), app("bad", "FINISHED", "FAILED")], "yarn.nodes": [] });
  render(() => <YarnView conn={{ ...conn, type: "yarn" }} tabKey="conn:c" />);
  await waitFor(() => expect(document.querySelector("tr[data-row=run]")).not.toBeNull());
  fireEvent.click(screen.getByText("Failed", { selector: ".segmented button" }));
  fireEvent.input(screen.getByPlaceholderText("Filter"), { target: { value: "bad" } });
  fireEvent.click(screen.getByText("Nodes", { selector: ".subtab-label" }));
  requestAppSelection("c", "run");
  await waitFor(() => expect(document.querySelector(".detail-header .app-id")?.textContent).toBe("run"));
  expect(document.querySelector("tr[data-row=run]")).not.toBeNull();
  expect((screen.getByPlaceholderText("Filter") as HTMLInputElement).value).toBe("");
  expect(pendingAppSelection("c")).toBeUndefined();
});

it("reports a requested YARN application that is not in the list", async () => {
  answer({ "yarn.applications": [app("run", "RUNNING", "UNDEFINED")] });
  requestAppSelection("c", "gone");
  render(() => <YarnView conn={{ ...conn, type: "yarn" }} tabKey="conn:c" />);
  await waitFor(() => expect(messages()).toMatchObject([{ kind: "info", text: "YARN does not list application gone." }]));
  expect(pendingAppSelection("c")).toBeUndefined();
});

it("closes the YARN application after an edit of the URL, but not after a rename", async () => {
  answer({ "yarn.applications": [app("run", "RUNNING", "UNDEFINED")] });
  const yarn: Connection = { ...conn, type: "yarn" };
  const [edited, setEdited] = createSignal(yarn);
  render(() => <YarnView conn={edited()} tabKey="conn:c" />);
  await waitFor(() => expect(document.querySelector("tr[data-row=run]")).not.toBeNull());
  fireEvent.click(document.querySelector("tr[data-row=run]")!);
  setEdited({ ...yarn, name: "new name" });
  expect(document.querySelector(".detail-header .app-id")?.textContent).toBe("run");
  setEdited({ ...yarn, url: "http://new" });
  expect(document.querySelector(".detail-header")).toBeNull();
});

it("shows the used part of the memory and the cores of a YARN node", async () => {
  answer({ "yarn.applications": [], "yarn.nodes": [
    { id: "n1", usedMemoryMB: 12 * 1024, availMemoryMB: 52 * 1024, usedVirtualCores: 3, availableVirtualCores: 5 },
  ] });
  render(() => <YarnView conn={{ ...conn, type: "yarn" }} tabKey="conn:c" />);
  fireEvent.click(await screen.findByText("Nodes", { selector: ".subtab-label" }));
  await screen.findByText("12.0 / 64.0 GiB");
  await screen.findByText("3 / 8");
});

it("shows a full error meter for a YARN queue over its capacity", async () => {
  answer({ "yarn.applications": [], "yarn.scheduler": { queues: [{ path: "root.prod", capacity: 40, usedCapacity: 130 }] } });
  render(() => <YarnView conn={{ ...conn, type: "yarn" }} tabKey="conn:c" />);
  fireEvent.click(await screen.findByText("Queues", { selector: ".subtab-label" }));
  await screen.findByText("130.0 %");
  const fill = screen.getByRole("meter", { name: "Used" }).firstElementChild as HTMLElement;
  expect([fill.className, fill.style.width]).toEqual(["fill error", "100%"]);
});

it("shows a YARN queue that runs as healthy, without a spinner", async () => {
  answer({ "yarn.applications": [], "yarn.scheduler": { queues: [{ path: "root.prod", state: "RUNNING" }] } });
  render(() => <YarnView conn={{ ...conn, type: "yarn" }} tabKey="conn:c" />);
  fireEvent.click(await screen.findByText("Queues", { selector: ".subtab-label" }));
  const state = await screen.findByText("Running", { selector: "td .status-cell" });
  expect(state.querySelector(".status-icon.success")).not.toBeNull();
});

it("opens and closes the details of a YARN application, and does not open them again after a refresh", async () => {
  const list = [app("run", "RUNNING", "UNDEFINED")];
  answer({ "yarn.applications": list });
  render(() => <YarnView conn={{ ...conn, type: "yarn" }} tabKey="conn:c" />);
  const row = () => document.querySelector("tr[data-row=run]");
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["c"] });
  await waitFor(() => expect(row()).not.toBeNull());
  expect(screen.queryByRole("separator")).toBeNull();
  fireEvent.click(row()!);
  fireEvent.click(screen.getByTitle("Close details"));
  expect(document.querySelector(".detail-header")).toBeNull();
  fireEvent.click(row()!);
  answer({ "yarn.applications": [] });
  await refresh();
  await waitFor(() => expect(document.querySelector(".detail-header")).toBeNull());
  answer({ "yarn.applications": list });
  await refresh();
  await waitFor(() => expect(row()).not.toBeNull());
  expect(document.querySelector(".detail-header")).toBeNull();
});

it("tells why a waiting YARN application has no logs, and shows its diagnostics first", async () => {
  const reason = "Queue's AM resource limit exceeded.";
  answer({
    "yarn.applications": [{ ...app("wait", "ACCEPTED", "UNDEFINED"), diagnostics: reason }],
    "yarn.application.attempts": [{ id: 1, appAttemptId: "attempt_1", containerId: "", nodeId: "", logsLink: "" }],
    "yarn.containers": [],
  });
  render(() => <YarnView conn={{ ...conn, type: "yarn" }} tabKey="conn:c" />);
  fireEvent.click((await screen.findAllByText("wait"))[0]);
  const diagnostics = await screen.findByText(reason);
  const id = screen.getByText("Application ID");
  expect(diagnostics.compareDocumentPosition(id) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(screen.getByText("Logs"));
  await screen.findByText("This application has no containers, so it has no logs.");
  expect(screen.queryByLabelText("Container")).toBeNull();
  const reads = calls("yarn.application.attempts").length;
  fireEvent.click(screen.getByText("Retry"));
  await waitFor(() => expect(calls("yarn.application.attempts")).toHaveLength(reads + 1));
  expect(calls("yarn.log.files")).toEqual([]);
});

it("tells that the log of the application master is empty before the other containers arrive", async () => {
  answer({
    "yarn.application.attempts": [{ id: 1, appAttemptId: "attempt_1", containerId: "c_1" }],
    "yarn.containers": new Promise(() => {}),
    "yarn.log.files": { source: "NODE", files: [] },
  });
  render(() => <YarnLogs conn={() => ({ ...conn, type: "yarn" })} appId="a" active />);
  await screen.findByText("No log output");
});

it("does not tell that a YARN log is empty while its files still load", async () => {
  answer({ "yarn.application.attempts": [{ id: 1, appAttemptId: "attempt_1", containerId: "c_1" }], "yarn.containers": [] });
  const others = call.getMockImplementation()!;
  let sendFiles!: (files: unknown) => void;
  const files = new Promise((resolve) => { sendFiles = resolve; });
  call.mockImplementation((method: string) => (method === "yarn.log.files" ? files : others(method)));
  render(() => <YarnLogs conn={() => ({ ...conn, type: "yarn" })} appId="a" active />);
  await waitFor(() => expect(calls("yarn.log.files")).toHaveLength(1));
  expect(screen.queryByText("No log output")).toBeNull();
  sendFiles({ source: "NODE", files: [] });
  await screen.findByText("No log output");
});

it("reads the log of the next YARN application only with its own container and file", async () => {
  call.mockImplementation(async (method: string, params: { appId?: string; containerId?: string }) => {
    await new Promise((done) => setTimeout(done, 5));
    if (method === "yarn.applications") return [app("a", "RUNNING", "UNDEFINED"), app("b", "FINISHED", "FAILED")];
    if (method === "yarn.application.attempts") {
      return [{ id: 1, appAttemptId: params.appId, containerId: `c_${params.appId}`, logsLink: "http://n:8042/x" }];
    }
    if (method === "yarn.containers") return [{ id: "c_a" }, { id: "c_a_2" }];
    if (method === "yarn.log.files") return { source: "NODE", files: [{ name: `log_${params.containerId}`, size: 5 }] };
    return { start: 0, end: 5, total: 5, text: `text of ${params.containerId}` };
  });
  render(() => <YarnView conn={{ ...conn, type: "yarn" }} tabKey="conn:c" />);
  await waitFor(() => expect(document.querySelector("tr[data-row=a]")).not.toBeNull());
  fireEvent.click(document.querySelector("tr[data-row=a]")!);
  fireEvent.click(await screen.findByText("Logs"));
  await screen.findByText("text of c_a");
  fireEvent.click(document.querySelector("tr[data-row=b]")!);
  await screen.findByText("text of c_b");
  expect(calls("yarn.log").map((p) => [p.containerId, p.file])).toEqual([["c_a", "log_c_a"], ["c_b", "log_c_b"]]);
});
