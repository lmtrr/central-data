// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import DialogHost from "../components/DialogHost";
import type { Connection } from "../connections/types";
import { fallbackMenu } from "../contextmenu";
import { clearMessages, messages } from "../status";
import { setState, state } from "../store";
import { pendingAppSelection, requestAppSelection } from "../viewRequests";
import { queryClient } from "./spark/query";
import SparkMasterView from "./SparkMasterView";

const call = vi.hoisted(() => vi.fn());
const openUrl = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../sidecar", () => ({ callSidecar: call }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl }));

const conn = { id: "m", name: "m", type: "spark-master", url: "http://master:8080", authType: "none" } as Connection;
const app = (id: string, appState: string, active: boolean) => ({
  id, active, name: `name of ${id}`, user: "etl", state: appState, cores: 1, memoryPerExecutorMB: 512, startTime: 1, duration: 5,
});
const driver = (id: string, driverState: string, active: boolean) => ({
  id, active, mainClass: `main.${id}`, state: driverState, cores: 1, memoryMB: 512, worker: null, startTime: 1,
});
const master = {
  status: "ALIVE", aliveWorkers: 1, cores: 8, coresUsed: 3, memoryMB: 4096, memoryUsedMB: 1024,
  workers: [{
    id: "worker-1", host: "10.0.0.1", port: 7078, webUiAddress: "http://10.0.0.1:8081", state: "ALIVE",
    cores: 8, coresUsed: 3, memoryMB: 4096, memoryUsedMB: 1024, lastHeartbeat: 1,
  }],
  applications: [app("run", "RUNNING", true), app("wait", "WAITING", true), app("done", "FINISHED", false), app("kill", "KILLED", false)],
  drivers: [driver("d-run", "RUNNING", true), driver("d-bad", "FAILED", false)],
};
let results: Record<string, unknown>;

beforeEach(() => {
  results = { "sparkMaster.state": master, "sparkMaster.application.kill": { state: "KILLED" }, "sparkMaster.driver.kill": { state: "KILLED" } };
  call.mockImplementation(async (method: string) => results[method]);
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  queryClient.clear();
  clearMessages();
  setState({ connections: [], tabs: [], activeTab: null });
  call.mockReset();
});

const calls = (method: string) => call.mock.calls.filter(([m]) => m === method).map(([, params]) => params);
const show = () => render(() => <><SparkMasterView conn={conn} tabKey="conn:m" /><DialogHost /></>);
const click = async (text: string, selector = "*") => fireEvent.click(await screen.findByText(text, { selector }));
const openTab = (name: string) => click(name, ".subtab-label");
const row = (id: string) => document.querySelector(`tr[data-row="${id}"]`)!;
const rows = () => [...document.querySelectorAll("tr[data-row]")].map((r) => r.getAttribute("data-row"));

it("shows the summary, the drivers and the workers with one request", async () => {
  show();
  await screen.findByText("name of run");
  const summary = [...document.querySelectorAll(".metric")].map((m) => m.querySelector(".label")!.textContent + ": " + m.querySelector(".value")!.textContent);
  expect(summary).toEqual(["Workers alive: 1", "Cores: 3 / 8", "Memory: 1.0 / 4.0 GiB", "Running apps: 1", "Status: Alive"]);
  await openTab("Drivers");
  await screen.findByText("main.d-run");
  await openTab("Workers");
  await click("10.0.0.1:7078");
  expect(openUrl).not.toHaveBeenCalled();
  expect(row("worker-1").classList).toContain("selected");
  await click("Open web UI");
  expect(openUrl).toHaveBeenCalledWith("http://10.0.0.1:8081");
  expect(calls("sparkMaster.state")).toHaveLength(1);
});

it("shows a full cluster in the neutral color", async () => {
  const full = { coresUsed: 8, memoryUsedMB: 4096 };
  results["sparkMaster.state"] = { ...master, ...full, workers: [{ ...master.workers[0], ...full }] };
  show();
  await screen.findByText("name of run");
  await openTab("Workers");
  const fills = [...document.querySelectorAll(".meter .fill")].map((fill) => fill.className.trim());
  expect(fills).toEqual(["fill", "fill", "fill", "fill"]);
});

it("sorts the workers by the used memory", async () => {
  const [worker] = master.workers;
  results["sparkMaster.state"] = { ...master, workers: [
    { ...worker, id: "large", memoryUsedMB: 2048 }, { ...worker, id: "small", memoryUsedMB: 900 }, { ...worker, id: "medium", memoryUsedMB: 1024 },
  ] };
  show();
  await screen.findByText("name of run");
  await openTab("Workers");
  await click("Memory used");
  expect(rows()).toEqual(["large", "medium", "small"]);
  expect(row("small").textContent).toContain("900.0 MiB / 4.0 GiB");
});

it("filters the applications by state", async () => {
  show();
  await screen.findByText("name of run");
  const shown: Record<string, unknown> = {};
  for (const name of ["Active", "Finished", "Failed"]) {
    await click(name, ".segmented button");
    shown[name] = rows().sort();
  }
  expect(shown).toEqual({ Active: ["run", "wait"], Finished: ["done"], Failed: ["kill"] });
});

it("stops only an active application, and only after a confirmation", async () => {
  show();
  await click("name of done");
  await waitFor(() => expect(document.querySelector(".detail-header .app-id")?.textContent).toBe("done"));
  expect(screen.queryByText("Stop")).toBeNull();
  await click("name of run");
  await click("Stop");
  await screen.findByText('Stop "name of run"?');
  expect(calls("sparkMaster.application.kill")).toEqual([]);
  await click("Stop application", ".modal button");
  await waitFor(() => expect(calls("sparkMaster.application.kill")).toEqual([
    expect.objectContaining({ baseUrl: "http://master:8080", appId: "run" })]));
  await waitFor(() => expect(calls("sparkMaster.state")).toHaveLength(2));
});

it.each([
  { list: "applications", tabName: "Applications", name: "name of run", confirm: "Stop application", id: "run", item: app },
  { list: "drivers", tabName: "Drivers", name: "main.d-run", confirm: "Stop driver", id: "d-run", item: driver },
])("reads the $list again after a stop until the stopped one ends", async ({ list, tabName, name, confirm, id, item }) => {
  show();
  await screen.findByText("name of run");
  await openTab(tabName);
  await click(name);
  await click("Stop");
  const button = await screen.findByText(confirm, { selector: ".modal button" });
  vi.useFakeTimers();
  fireEvent.click(button);
  await vi.advanceTimersByTimeAsync(100);
  expect(row(id).textContent).toContain("Running");
  results["sparkMaster.state"] = { ...master, [list]: [item(id, "KILLED", false)] };
  await vi.advanceTimersByTimeAsync(5_000);
  expect(row(id).textContent).toContain("Killed");
  const reads = calls("sparkMaster.state").length;
  await vi.advanceTimersByTimeAsync(120_000);
  expect(calls("sparkMaster.state")).toHaveLength(reads);
});

it.each([
  ["KILLED", "The Spark master stopped run"],
  ["FINISHED", "run ended with the state Finished"],
  [null, "run ended"],
])("tells how an application ended when its state after a stop is %s", async (appState, text) => {
  results["sparkMaster.application.kill"] = { state: appState };
  show();
  await click("name of run");
  await click("Stop");
  await click("Stop application", ".modal button");
  await waitFor(() => expect(messages()).toMatchObject([{ kind: "success", text }]));
});

it("shows the error when the master did not stop a driver", async () => {
  call.mockImplementation(async (method: string) => {
    if (method === "sparkMaster.driver.kill") throw new Error("The master did not stop d-run.");
    return results[method];
  });
  show();
  await openTab("Drivers");
  await click("main.d-run");
  await click("Stop");
  await click("Stop driver", ".modal button");
  await waitFor(() => expect(messages()).toMatchObject([
    { kind: "error", text: expect.stringContaining("The master did not stop d-run.") }]));
  expect(calls("sparkMaster.driver.kill")).toEqual([expect.objectContaining({ driverId: "d-run" })]);
});

it("tells the user to use the active master when this one is in standby", async () => {
  results["sparkMaster.state"] = { ...master, status: "STANDBY", workers: [], applications: [], drivers: [] };
  show();
  await screen.findByText(/This master is in standby and has no data. Use the address of the active master/);
});

it("opens an application in the Spark History connection", async () => {
  setState({ connections: [{ id: "h", name: "history", type: "spark-history", url: "http://h", authType: "none" }] });
  show();
  await click("name of done");
  await click("Open in Spark");
  expect(state.activeTab).toBe("conn:h");
  expect(pendingAppSelection("h")).toBe("done");
});

it("does not show an application that waits for resources as a success", async () => {
  show();
  await screen.findByText("name of wait");
  expect(row("wait").querySelector(".status-icon")!.classList).toContain("pending");
});

it("shows a requested application also when the filters and the tab hide it", async () => {
  show();
  await screen.findByText("name of run");
  await click("Failed", ".segmented button");
  fireEvent.input(screen.getByPlaceholderText("Filter"), { target: { value: "kill" } });
  await openTab("Workers");
  requestAppSelection("m", "run");
  await waitFor(() => expect(document.querySelector(".detail-header .app-id")?.textContent).toBe("run"));
  expect(row("run").classList).toContain("selected");
  expect((screen.getByPlaceholderText("Filter") as HTMLInputElement).value).toBe("");
  expect(pendingAppSelection("m")).toBeUndefined();
});

it("reports a requested application that the master does not list", async () => {
  requestAppSelection("m", "gone");
  show();
  await waitFor(() => expect(messages()).toMatchObject([
    { kind: "info", text: "The Spark master does not list application gone." }]));
  expect(pendingAppSelection("m")).toBeUndefined();
});

it("closes the application after an edit of the URL, but not after a rename", async () => {
  const [edited, setEdited] = createSignal(conn);
  render(() => <SparkMasterView conn={edited()} tabKey="conn:m" />);
  await click("name of run");
  setEdited({ ...conn, name: "new name" });
  expect(document.querySelector(".detail-header .app-id")?.textContent).toBe("run");
  setEdited({ ...conn, url: "http://new:8080" });
  expect(document.querySelector(".detail-header")).toBeNull();
});

it("filters the drivers and the workers, each with its own text", async () => {
  results["sparkMaster.state"] = { ...master, workers: [master.workers[0], { ...master.workers[0], id: "worker-2", host: "10.0.0.2" }] };
  show();
  await openTab("Drivers");
  await screen.findByText("main.d-run");
  fireEvent.input(screen.getByLabelText("Filter drivers"), { target: { value: "d-bad" } });
  await waitFor(() => expect(rows()).toEqual(["d-bad"]));
  await openTab("Workers");
  await waitFor(() => expect(rows()).toEqual(["worker-1", "worker-2"]));
  fireEvent.input(screen.getByLabelText("Filter workers"), { target: { value: "0.2:" } });
  await waitFor(() => expect(rows()).toEqual(["worker-2"]));
});

it.each([
  { tabName: "Applications", label: "Stop Application…", active: "name of run", ended: "name of done" },
  { tabName: "Drivers", label: "Stop Driver…", active: "main.d-run", ended: "main.d-bad" },
])("offers a stop in the menu of a row of $tabName, but not for a row that ended", async ({ tabName, label, active, ended }) => {
  const menuItem = async (name: string) => {
    fireEvent.contextMenu(await screen.findByText(name));
    return fallbackMenu()!.items.find((item) => item.label === label)!;
  };
  show();
  await screen.findByText("name of run");
  await openTab(tabName);
  expect((await menuItem(ended)).disabled).toBe(true);
  (await menuItem(active)).onClick!();
  await screen.findByText(`Stop "${active}"?`);
  await click("Cancel", ".modal button");
});
