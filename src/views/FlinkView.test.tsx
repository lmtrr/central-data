// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import DialogHost from "../components/DialogHost";
import type { MenuItem } from "../components/PopupMenu";
import type { Connection } from "../connections/types";
import { clearMessages, messages, tasks } from "../status";
import { requestAppSelection } from "../viewRequests";
import FlinkView from "./FlinkView";
import { queryClient } from "./spark/query";

const call = vi.hoisted(() => vi.fn());
const menus = vi.hoisted(() => ({ items: [] as MenuItem[] }));
vi.mock("../contextmenu", () => ({
  copyText: vi.fn(),
  openContextMenu: (_event: Event, items: MenuItem[]) => { menus.items = items; },
}));
vi.mock("../sidecar", () => ({ callSidecar: call }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

const conn = { id: "f", name: "f", type: "flink", url: "http://localhost:8081/", authType: "none" } as Connection;
const job = { id: "a".repeat(32), name: "Orders", state: "RUNNING", startTime: 1, endTime: null, duration: 5, runningTasks: 2, totalTasks: 2 };
const failed = { ...job, id: "b".repeat(32), name: "Payments", state: "FAILED", runningTasks: 0 };
let results: Record<string, unknown>;

beforeEach(() => {
  results = {
    "flink.overview": { version: "1.20.1", taskManagers: 1, slots: 4, freeSlots: 2, running: 1, finished: 0, cancelled: 0, failed: 1 },
    "flink.jobs": [job, failed],
    "flink.job.vertices": [{ id: "v", name: "Source: Kafka", status: "RUNNING", parallelism: 2 }],
    "flink.job.exceptions": [{ name: "java.io.IOException", time: 1, task: "Sink (1/2)", stackTrace: "java.io.IOException: disk full\n\tat A.b" }],
    "flink.job.checkpoints": { enabled: false, completed: 0, failed: 0, history: [] },
    "flink.job.cancel": {},
  };
  call.mockImplementation(async (method: string) => results[method]);
});
afterEach(() => { vi.useRealTimers(); clearMessages(); cleanup(); queryClient.clear(); call.mockReset(); });

const calls = (method: string) => call.mock.calls.filter(([m]) => m === method).map(([, params]) => params);
const open = () => render(() => <><FlinkView conn={conn} tabKey="conn:f" /><DialogHost /></>);
const click = async (text: string) => fireEvent.click(await screen.findByText(text));

it("shows the vertices, the exceptions and the missing checkpoints of a job", async () => {
  open();
  await screen.findByText("2 / 4");
  await click("Payments");
  await screen.findByText("Source: Kafka");
  await click("Exceptions");
  await screen.findByText(/disk full/);
  await click("Checkpoints");
  await screen.findByText("This job has no checkpoints.");
  expect(calls("flink.job.exceptions")[0]).toMatchObject({ jobId: failed.id });
});

it("shows how busy the tasks of a vertex are, and no value for a source", async () => {
  const vertex = (id: string, busyPercent: number | null) => ({ id, name: id, status: "RUNNING", parallelism: 1, busyPercent, backpressurePercent: 40 });
  results["flink.job.vertices"] = [vertex("slow", 97), vertex("source", null)];
  open();
  await click("Payments");
  await screen.findByText("slow");
  const values = (header: string) => screen.queryAllByRole("meter", { name: header }).map((meter) => meter.closest("td")!.textContent);
  expect(values("Busy (max.)")).toEqual(["97 %"]);
  expect(values("Backpressure (max.)")).toEqual(["40 %", "40 %"]);
});

it("says that the server keeps no history when it counts checkpoints but lists none", async () => {
  results["flink.job.checkpoints"] = { enabled: true, completed: 12, failed: 0, history: [] };
  open();
  await click("Payments");
  await click("Checkpoints");
  await screen.findByText("12 completed, 0 failed");
  await screen.findByText("The server keeps no checkpoint history");
  expect(screen.queryByText("No checkpoints yet")).toBeNull();
});

it("shows the last cause of an exception above its stack trace", async () => {
  results["flink.job.exceptions"] = [{ name: "JobException", time: 1, task: null,
    stackTrace: "JobException: Recovery is suppressed\n\tat A.b\nCaused by: E: first\n\tat C.d\nCaused by: java.net.UnknownHostException: nohost\n\t... 3 more\n" }];
  open();
  await click("Payments");
  await click("Exceptions");
  await screen.findByText("java.net.UnknownHostException: nohost");
});

it("shows no number of running tasks for a job that ended", async () => {
  open();
  await screen.findByText("Payments");
  screen.getByText("2/2");
  expect(screen.queryByText("0/2")).toBeNull();
});

it("filters the jobs by state", async () => {
  open();
  await screen.findByText("Orders");
  fireEvent.click(screen.getByText("Failed", { selector: ".segmented button" }));
  await waitFor(() => expect(screen.queryByText("Orders")).toBeNull());
  screen.getByText("Payments");
});

it("tells that the state filter hides all jobs", async () => {
  results["flink.jobs"] = [job];
  open();
  await screen.findByText("Orders");
  fireEvent.click(screen.getByText("Failed", { selector: ".segmented button" }));
  await screen.findByText("No jobs have this state");
});

it("has a filter for canceled jobs", async () => {
  results["flink.jobs"] = [job, { ...failed, name: "Refunds", state: "CANCELED" }];
  open();
  await screen.findByText("Refunds");
  fireEvent.click(screen.getByText("Canceled", { selector: ".segmented button" }));
  await waitFor(() => expect(screen.queryByText("Orders")).toBeNull());
  expect(screen.getByText("Refunds")).toBeTruthy();
});

it("stops only an active job, and only after a confirmation", async () => {
  open();
  await click("Payments");
  await screen.findByText("Open in Flink");
  expect(screen.queryByText("Stop job")).toBeNull();
  await click("Orders");
  await click("Stop job");
  await screen.findByText('Stop "Orders"?');
  expect(calls("flink.job.cancel")).toEqual([]);
  fireEvent.click(screen.getByText("Stop job", { selector: ".modal button" }));
  await waitFor(() => expect(calls("flink.job.cancel")).toEqual([expect.objectContaining({ jobId: job.id })]));
  await waitFor(() => expect(calls("flink.jobs")).toHaveLength(2));
});

it("reads the jobs again after a stop until the job ends", async () => {
  open();
  await click("Orders");
  await click("Stop job");
  await screen.findByText('Stop "Orders"?');
  results["flink.jobs"] = [{ ...job, state: "CANCELLING" }];
  vi.useFakeTimers();
  fireEvent.click(screen.getByText("Stop job", { selector: ".modal button" }));
  await vi.advanceTimersByTimeAsync(100);
  screen.getByText("Cancelling");
  results["flink.jobs"] = [{ ...job, state: "CANCELED" }];
  await vi.advanceTimersByTimeAsync(5_000);
  screen.getByText("Canceled", { selector: "td *" });
  const reads = calls("flink.jobs").length;
  await vi.advanceTimersByTimeAsync(120_000);
  expect(calls("flink.jobs")).toHaveLength(reads);
});

const POLL_MS = 2000;
const REQUEST_ID = "c".repeat(32);

async function startSavepoint(menuItem: string, folder: string) {
  results["flink.job.savepoint"] = { requestId: REQUEST_ID };
  const view = open();
  await click("Orders");
  await click("Savepoint…");
  await click(menuItem);
  const dialog = await screen.findByRole("alertdialog");
  fireEvent.input(dialog.querySelector("input")!, { target: { value: folder } });
  vi.useFakeTimers();
  fireEvent.click(dialog.querySelector(".modal-footer button:last-child")!);
  await vi.advanceTimersByTimeAsync(0);
  return view;
}

const status = (value: object) => ({ completed: true, location: null, failure: null, ...value });
const lastMessage = () => messages().at(-1);

it("reports the location of a savepoint when it completes", async () => {
  results["flink.job.savepoint.status"] = status({ completed: false });
  await startSavepoint("Make a Savepoint…", " s3://b/sp ");
  expect(calls("flink.job.savepoint")).toEqual([expect.objectContaining({ jobId: job.id, stop: false, targetDirectory: "s3://b/sp" })]);
  await vi.advanceTimersByTimeAsync(POLL_MS);
  expect(tasks().map((t) => t.label)).toEqual(["Making a savepoint of Orders…"]);
  results["flink.job.savepoint.status"] = status({ location: "s3://b/sp/1" });
  await vi.advanceTimersByTimeAsync(POLL_MS);
  expect(calls("flink.job.savepoint.status")).toEqual(Array(2).fill(expect.objectContaining({ jobId: job.id, requestId: REQUEST_ID })));
  expect(lastMessage()).toMatchObject({ kind: "success", text: expect.stringContaining("s3://b/sp/1") });
  expect(tasks()).toEqual([]);
});

it("reports the cause of a failed stop with a savepoint", async () => {
  results["flink.job.savepoint.status"] = status({ failure: "java.io.IOException: disk full" });
  await startSavepoint("Stop with a Savepoint…", "");
  await vi.advanceTimersByTimeAsync(POLL_MS);
  expect(lastMessage()).toMatchObject({ kind: "error", text: expect.stringContaining("java.io.IOException: disk full") });
});

it("starts a savepoint without a target directory when the folder is empty", async () => {
  results["flink.job.savepoint.status"] = status({});
  await startSavepoint("Stop with a Savepoint…", "");
  expect(calls("flink.job.savepoint")).toEqual([expect.objectContaining({ stop: true })]);
  expect(calls("flink.job.savepoint")[0]).not.toHaveProperty("targetDirectory");
  await vi.advanceTimersByTimeAsync(POLL_MS);
});

it("does not start a savepoint when the user cancels the prompt", async () => {
  open();
  await click("Orders");
  await click("Savepoint…");
  await click("Stop with a Savepoint…");
  await screen.findByText(/Flink stops the job after the savepoint completes/);
  await click("Cancel");
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(calls("flink.job.savepoint")).toEqual([]);
});

it("stops the polling after 3 failed status requests in a row", async () => {
  const outcomes = ["fail", "fail", "ok", "fail", "fail", "fail"];
  await startSavepoint("Make a Savepoint…", "");
  call.mockImplementation(async (method: string) => {
    if (method !== "flink.job.savepoint.status") return results[method];
    if (outcomes.shift() === "ok") return status({ completed: false });
    throw "HTTP 503";
  });
  await vi.advanceTimersByTimeAsync(5 * POLL_MS);
  expect(messages()).toEqual([]);
  await vi.advanceTimersByTimeAsync(5 * POLL_MS);
  expect(calls("flink.job.savepoint.status")).toHaveLength(6);
  expect(lastMessage()).toMatchObject({ kind: "error", text: expect.stringContaining("HTTP 503") });
});

it("stops the polling after 10 minutes and says that Flink continues", async () => {
  results["flink.job.savepoint.status"] = status({ completed: false });
  await startSavepoint("Make a Savepoint…", "");
  await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
  expect(lastMessage()).toMatchObject({ kind: "error", text: expect.stringContaining("Flink continues the savepoint") });
  const polls = calls("flink.job.savepoint.status").length;
  await vi.advanceTimersByTimeAsync(5 * POLL_MS);
  expect(calls("flink.job.savepoint.status")).toHaveLength(polls);
});

it("stops the polling when the view is removed", async () => {
  results["flink.job.savepoint.status"] = status({ completed: false });
  const view = await startSavepoint("Make a Savepoint…", "");
  await vi.advanceTimersByTimeAsync(POLL_MS);
  view.unmount();
  await vi.advanceTimersByTimeAsync(5 * POLL_MS);
  expect(calls("flink.job.savepoint.status")).toHaveLength(1);
  expect(tasks()).toEqual([]);
});

it("reads the log of the JobManager first, and the log of a task manager after a choice", async () => {
  results["flink.taskmanagers"] = [{ id: "host:1-a" }];
  results["flink.log.files"] = [{ name: "flink.out", size: 3 }, { name: "flink.log", size: 5 }];
  results["flink.log"] = { start: 0, end: 5, total: 5, text: "ready" };
  open();
  await click("Logs");
  await screen.findByText("ready");
  expect(calls("flink.log")[0]).toMatchObject({ baseUrl: conn.url, file: "flink.log" });
  expect(calls("flink.log")[0]).not.toHaveProperty("taskManagerId");
  await screen.findByText("Task manager host:1-a");
  fireEvent.change(screen.getByLabelText("Log source"), { target: { value: "host:1-a" } });
  await waitFor(() => expect(calls("flink.log").at(-1)).toMatchObject({ taskManagerId: "host:1-a", file: "flink.log" }));
});

it("opens the newest log of the server, and not the log before a restart or the log of the command line", async () => {
  results["flink.log.files"] = [
    { name: "flink-me-standalonesession-0-host.log", size: 9, modifiedAt: 10 },
    { name: "flink-me-client-host.log", size: 9, modifiedAt: 30 },
    { name: "flink-me-standalonesession-1-host.log", size: 5, modifiedAt: 20 },
  ];
  results["flink.log"] = { start: 0, end: 5, total: 5, text: "ready" };
  open();
  await click("Logs");
  await screen.findByText("ready");
  expect(calls("flink.log")[0]).toMatchObject({ file: "flink-me-standalonesession-1-host.log" });
});

it("opens the logs of a task manager from its row, and keeps this choice when the tab changes", async () => {
  results["flink.taskmanagers"] = [{ id: "host:1-a" }, { id: "host:2-b" }];
  results["flink.log.files"] = [{ name: "flink.log", size: 5 }];
  results["flink.log"] = { start: 0, end: 5, total: 5, text: "ready" };
  open();
  const openTab = async (name: string) => fireEvent.click(await screen.findByText(name, { selector: ".subtab-label" }));
  await openTab("Task managers");
  fireEvent.contextMenu(await screen.findByText("host:2-b"));
  menus.items.find((item) => item.label === "Open Logs")!.onClick!();
  await screen.findByText("ready");
  expect(calls("flink.log").map((params) => params.taskManagerId)).toEqual(["host:2-b"]);
  await openTab("Task managers");
  await openTab("Logs");
  expect((await screen.findByLabelText("Log source") as HTMLSelectElement).value).toBe("host:2-b");
});

it("closes the job after an edit of the SSH tunnel, but not after a rename", async () => {
  const [edited, setEdited] = createSignal(conn);
  render(() => <FlinkView conn={edited()} tabKey="conn:f" />);
  await click("Orders");
  await screen.findByText("Open in Flink");
  setEdited({ ...conn, name: "new name" });
  expect(screen.getByText("Open in Flink")).toBeTruthy();
  setEdited({ ...conn, tunnel: { sshHost: "bastion" } });
  expect(screen.queryByText("Open in Flink")).toBeNull();
});

it("shows the used task slots of the cluster in a meter", async () => {
  results["flink.overview"] = { version: "1.20.1", taskManagers: 1, slots: 4, freeSlots: 1, running: 1, finished: 0, cancelled: 0, failed: 0 };
  open();
  const meter = await screen.findByRole("meter", { name: "Used task slots" });
  expect(meter.getAttribute("aria-valuenow")).toBe("3");
  expect(screen.getByText("3 / 4")).toBeTruthy();
});

it("shows the used slots of a task manager", async () => {
  results["flink.taskmanagers"] = [{ id: "host:1-a", slots: 4, freeSlots: 1 }];
  open();
  await click("Task managers");
  await screen.findByText("3 / 4");
  expect(screen.getByRole("meter", { name: "Used slots" }).getAttribute("aria-valuenow")).toBe("3");
});

it("opens and closes the details of a job, and keeps the detail tab", async () => {
  open();
  await screen.findByText("Payments");
  expect(screen.queryByRole("separator")).toBeNull();
  await click("Payments");
  await click("Exceptions");
  fireEvent.click(screen.getByTitle("Close details"));
  expect(screen.queryByRole("separator")).toBeNull();
  await click("Payments");
  await screen.findByText(/disk full/);
});

it("does not open the details again when a job comes back to the list", async () => {
  open();
  await click("Payments");
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["f"] });
  results["flink.jobs"] = [job];
  await refresh();
  await waitFor(() => expect(screen.queryByTitle("Close details")).toBeNull());
  results["flink.jobs"] = [job, failed];
  await refresh();
  await screen.findByText("Payments");
  expect(screen.queryByTitle("Close details")).toBeNull();
});

const shownJob = () => document.querySelector(".detail-header .app-id")?.textContent;

it("shows a requested job when the view opens after the request", async () => {
  requestAppSelection("f", job.id);
  open();
  await waitFor(() => expect(shownJob()).toBe(job.id));
});

it("shows a requested job also when the filters and the tab hide it", async () => {
  open();
  await screen.findByText("Orders");
  fireEvent.click(screen.getByText("Failed", { selector: ".segmented button" }));
  fireEvent.input(screen.getByPlaceholderText("Filter"), { target: { value: "pay" } });
  fireEvent.click(screen.getByText("Task managers", { selector: ".subtab-label" }));
  requestAppSelection("f", job.id);
  await waitFor(() => expect(shownJob()).toBe(job.id));
  expect(document.querySelector("tr.selected")?.getAttribute("data-row")).toBe(job.id);
  expect((screen.getByPlaceholderText("Filter") as HTMLInputElement).value).toBe("");
});

it("offers the actions of a job in the menu of its row, and a stop only for an active job", async () => {
  open();
  const menuItem = (name: string, label: string) => {
    fireEvent.contextMenu(screen.getByText(name, { selector: "td" }));
    return menus.items.find((item) => item.label === label);
  };
  await screen.findByText("Payments");
  expect(menuItem("Payments", "Open in Flink")).toBeTruthy();
  expect(menuItem("Payments", "Stop Job…")!.disabled).toBe(true);
  menuItem("Orders", "Stop Job…")!.onClick!();
  await screen.findByText('Stop "Orders"?');
  await click("Cancel");
});
