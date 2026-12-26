// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import DialogHost from "../components/DialogHost";
import type { Connection } from "../connections/types";
import { fallbackMenu } from "../contextmenu";
import { statusTone } from "../format";
import { queryClient } from "./spark/query";
import YarnView from "./YarnView";

const call = vi.hoisted(() => vi.fn());
const openUrl = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl }));
vi.mock("../sidecar", () => ({ callSidecar: call }));

afterEach(() => {
  cleanup();
  queryClient.clear();
  call.mockReset();
});

const conn = { id: "c", name: "c", type: "yarn", url: "http://localhost", authType: "none" } as Connection;
const app = (id: string, queue: string) =>
  ({ id: `id-${id}`, name: id, queue, state: "RUNNING", finalStatus: "UNDEFINED", progress: 1, startedTime: 1, elapsedTime: 1 });

function open(results: Record<string, unknown>) {
  call.mockImplementation(async (method: string) => ({ "yarn.applications": [], ...results })[method] ?? {});
  render(() => <><YarnView conn={conn} tabKey="conn:c" /><DialogHost /></>);
}

const tab = (name: string) => screen.getByRole("tab", { name: new RegExp(`^${name}`) });

it("shows the applications of a queue and of the queues below it", async () => {
  open({
    // The capacity scheduler of old versions gives the short name of the queue.
    "yarn.applications": [app("short", "daily"), app("full", "root.prod.daily"), app("other", "root.product")],
    "yarn.scheduler": { queues: [{ path: "root" }, { path: "root.prod" }, { path: "root.prod.daily" }, { path: "root.product" }] },
  });
  await screen.findByText("other");
  fireEvent.click(tab("Queues"));
  fireEvent.dblClick(await screen.findByText("root.prod"));

  await screen.findByText("short");
  expect(screen.getByText("full")).toBeTruthy();
  expect(screen.queryByText("other")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Queue: root.prod" }));
  await screen.findByText("other");
});

it("shows no time and no zero for an application that YARN hides from the user", async () => {
  open({ "yarn.applications": [{ ...app("hidden", "root.prod"), startedTime: 0, elapsedTime: 0, runningContainers: 0 }] });
  const row = (await screen.findByText("hidden")).closest("tr")!;
  expect(row.textContent).not.toContain("1970");
  expect(row.textContent).not.toContain("0 ms");
  fireEvent.click(row);
  expect((await screen.findByText("Running containers")).nextElementSibling?.textContent).toBe("—");
});

it("filters the nodes and the queues, each with its own text", async () => {
  open({
    "yarn.nodes": [{ id: "node-1:8041" }, { id: "node-2:8041" }],
    "yarn.scheduler": { queues: [{ path: "root.prod" }, { path: "root.dev" }] },
  });
  fireEvent.click(tab("Nodes"));
  await screen.findByText("node-1:8041");
  fireEvent.input(screen.getByLabelText("Filter nodes"), { target: { value: "node-2" } });
  await waitFor(() => expect(screen.queryByText("node-1:8041")).toBeNull());
  expect(screen.getByText("node-2:8041")).toBeTruthy();

  fireEvent.click(tab("Queues"));
  await screen.findByText("root.prod");
  fireEvent.input(screen.getByLabelText("Filter queues"), { target: { value: "dev" } });
  await waitFor(() => expect(screen.queryByText("root.prod")).toBeNull());
});

it("opens the web page of a node", async () => {
  open({ "yarn.nodes": [{ id: "node-1:8041", nodeHTTPAddress: "node-1:8042" }] });
  fireEvent.click(tab("Nodes"));
  fireEvent.click(await screen.findByText("node-1:8042"));
  expect(openUrl).toHaveBeenCalledWith("http://node-1:8042");
});

it("tells why a node is unhealthy", async () => {
  open({ "yarn.nodes": [{ id: "node-1:8041", state: "UNHEALTHY", healthReport: "1/1 local-dirs usable space is below 90 %" }] });
  fireEvent.click(tab("Nodes"));
  expect(await screen.findByText("1/1 local-dirs usable space is below 90 %")).toBeTruthy();
});

it("gives a color to the states of a lost node and of an application or a job that waits", () => {
  expect(["UNHEALTHY", "LOST"].map(statusTone)).toEqual(["error", "error"]);
  expect(["NEW", "NEW_SAVING", "CANCELLING", "DECOMMISSIONING"].map(statusTone)).toEqual(Array(4).fill("pending"));
});

it("warns about unhealthy and lost nodes in the summary, and only then", async () => {
  const problems = () => [...document.querySelectorAll(".metric")].filter((m) => m.querySelector(".status-icon.error")).map((m) => m.textContent);
  open({ "yarn.metrics": { activeNodes: 3, totalNodes: 5, unhealthyNodes: 1, lostNodes: 1 } });
  await screen.findByText("3 / 5");
  expect(problems()).toEqual(["Unhealthy nodes1", "Lost nodes1"]);

  cleanup();
  queryClient.clear();
  open({ "yarn.metrics": { activeNodes: 5, totalNodes: 5, unhealthyNodes: 0, lostNodes: 0 } });
  await screen.findByText("5 / 5");
  expect(screen.queryByText("Unhealthy nodes")).toBeNull();
});

it("uses the numbers of all partitions when YARN has them", async () => {
  const known = { allocatedMB: 4096, totalMB: 4096, allocatedVirtualCores: 4, totalVirtualCores: 4, containersAllocated: 4 };
  open({ "yarn.metrics": {
    ...known, crossPartitionMetricsAvailable: true, totalAllocatedContainersAcrossPartition: 5,
    totalUsedResourcesAcrossPartition: { memory: 6144, vCores: 5 }, totalClusterResourcesAcrossPartition: { memory: 8192, vCores: 16 },
  } });
  await screen.findByText("5 / 16");
  expect(screen.getByText("6.0 / 8.0 GiB")).toBeTruthy();

  cleanup();
  queryClient.clear();
  open({ "yarn.metrics": { ...known, crossPartitionMetricsAvailable: false } });
  await screen.findByText("4 / 4");
});

it("moves an active application to a queue that has no queues below it", async () => {
  open({
    "yarn.applications": [app("etl", "root.dev"), { ...app("old", "root.dev"), state: "FINISHED" }],
    "yarn.scheduler": { queues: ["root", "root.dev", "root.prod", "root.prod.daily"].map((path) => ({ path })) },
  });
  const move = async (name: string) => {
    fireEvent.contextMenu(await screen.findByText(name, { selector: "td" }));
    return fallbackMenu()!.items.find((item) => item.label === "Move to Queue…")!;
  };
  expect((await move("old")).disabled).toBe(true);
  (await move("etl")).onClick!();
  await screen.findByRole("option", { name: "root.prod.daily" });
  const queue = screen.getByLabelText("New queue");
  expect([...queue.querySelectorAll("option")].map((o) => o.textContent)).toEqual(["root.prod.daily"]);
  fireEvent.click(screen.getByRole("button", { name: "Move" }));
  await waitFor(() => expect(screen.queryByLabelText("New queue")).toBeNull());
  expect(call.mock.calls.find(([method]) => method === "yarn.application.move")![1])
    .toMatchObject({ appId: "id-etl", queue: "root.prod.daily" });
});

it("sends the short name of the queue to a YARN that gives short names, and keeps the dialog after an error", async () => {
  open({
    "yarn.applications": [app("etl", "dev")],
    "yarn.scheduler": { queues: ["root", "root.dev", "root.prod"].map((path) => ({ path })) },
  });
  const answer = call.getMockImplementation()!;
  call.mockImplementation(async (method: string) => {
    if (method === "yarn.application.move") throw new Error("the queue is full");
    return answer(method);
  });
  fireEvent.contextMenu(await screen.findByText("etl", { selector: "td" }));
  fallbackMenu()!.items.find((item) => item.label === "Move to Queue…")!.onClick!();
  await screen.findByRole("option", { name: "root.prod" });
  fireEvent.click(screen.getByRole("button", { name: "Move" }));
  await screen.findByText(/the queue is full/);
  expect(call.mock.calls.find(([method]) => method === "yarn.application.move")![1]).toMatchObject({ queue: "prod" });
});

it("offers the logs and a stop in the menu of an application, and a stop only for an active one", async () => {
  open({
    "yarn.applications": [app("etl", "daily"), { ...app("old", "daily"), state: "FINISHED" }],
    "yarn.application.attempts": [],
  });
  const menuItem = async (name: string, label: string) => {
    fireEvent.contextMenu(await screen.findByText(name, { selector: "td" }));
    return fallbackMenu()!.items.find((item) => item.label === label)!;
  };
  expect((await menuItem("old", "Stop Application…")).disabled).toBe(true);
  (await menuItem("old", "Open Logs")).onClick!();
  await waitFor(() => expect(tab("Logs").getAttribute("aria-selected")).toBe("true"));
  expect(document.querySelector(".detail-header .app-id")!.textContent).toBe("id-old");
  (await menuItem("etl", "Stop Application…")).onClick!();
  await screen.findByText('Stop "etl"?');
  fireEvent.click(screen.getByText("Cancel"));
});
