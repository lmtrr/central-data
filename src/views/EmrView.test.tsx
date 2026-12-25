// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Connection } from "../connections/types";
import { statusTone } from "../format";
import { clearMessages, messages } from "../status";
import { setState, state } from "../store";
import { onFolderRequest, pendingAppSelection, requestAppSelection } from "../viewRequests";
import EmrView from "./EmrView";
import { queryClient } from "./spark/query";

const call = vi.hoisted(() => vi.fn());
vi.mock("../sidecar", () => ({ callSidecar: call }));

const conn = { id: "c", name: "c", type: "emr", authType: "none", emr: { region: "us-east-1" } } as Connection;
const cluster = (id: string, state = "WAITING") => ({
  id, name: `name of ${id}`, state, stateReason: null, createdAt: "2026-01-01T00:00:00Z", readyAt: null,
  endedAt: "2026-01-01T02:00:00Z", normalizedInstanceHours: 8,
});
const detail = {
  ...cluster("j-1"), stateReasonCode: null, releaseLabel: "emr-7.1.0", applications: [{ name: "Spark", version: "3.5.0" }],
  logUri: "s3n://emr-logs/prod/", masterPublicDns: null, autoTerminate: false, terminationProtected: true,
  serviceRole: null, instanceProfile: null, subnetId: null, availabilityZone: null, instanceCollectionType: "INSTANCE_GROUP", tags: [],
};
const step = {
  id: "s-1", name: "etl", state: "FAILED", actionOnFailure: "CONTINUE", jar: "command-runner.jar", mainClass: null,
  args: ["spark-submit", "etl.py"], createdAt: null, startedAt: "2026-01-01T00:00:00Z", endedAt: "2026-01-01T00:01:00Z",
  failureReason: "Unknown Error.", failureMessage: "Exit code 1", failureLogFile: "s3://emr-logs/stderr.gz",
};

type Params = Record<string, unknown>;
let answers: Record<string, (params: Params) => unknown>;
const callsOf = (method: string) => call.mock.calls.filter(([m]) => m === method).map(([, params]) => params as Params);
const methods = () => call.mock.calls.map(([method]) => method);
const click = async (text: string) => fireEvent.click(await screen.findByText(text));

beforeEach(() => {
  answers = {
    "emr.clusters": () => ({ clusters: [cluster("j-1")], marker: null }),
    "emr.cluster": () => detail,
    "emr.steps": () => ({ steps: [step], marker: null }),
    "emr.instances": () => [],
  };
  call.mockImplementation(async (method: string, params: Params) => answers[method](params));
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  clearMessages();
  call.mockReset();
  setState({ connections: [], tabs: [], activeTab: null });
});

const show = () => render(() => <EmrView conn={conn} tabKey="conn:c" />);

it("sends the state filter to the server, and closes a cluster that is not in the new list", async () => {
  answers["emr.clusters"] = ({ states }) => ({
    clusters: (states as string[] | undefined)?.includes("TERMINATED_WITH_ERRORS") ? [cluster("j-2")] : [cluster("j-1")], marker: null,
  });
  show();
  await click("name of j-1");
  await screen.findByText("Copy ID");
  await click("Failed");
  await screen.findByText("name of j-2");
  await click("All");
  await screen.findByText("name of j-1");
  expect(screen.queryByText("Copy ID")).toBeNull();
  expect(callsOf("emr.clusters").map(({ states }) => states)).toEqual([
    ["STARTING", "BOOTSTRAPPING", "RUNNING", "WAITING", "TERMINATING"], ["TERMINATED_WITH_ERRORS"], undefined,
  ]);
});

it("adds the next page of clusters", async () => {
  answers["emr.clusters"] = ({ marker }) => marker === "next"
    ? { clusters: [cluster("j-2")], marker: null }
    : { clusters: [cluster("j-1")], marker: "next" };
  show();
  await screen.findByText(/^This list is partial\. The app loaded 1 cluster\./);
  await click("Load more");
  await screen.findByText("name of j-2");
  expect(screen.getByText("name of j-1")).toBeTruthy();
  expect(screen.queryByText("Load more")).toBeNull();
});

it("does not tell that there are no clusters while more pages exist", async () => {
  answers["emr.clusters"] = ({ marker }) => ({ clusters: [], marker: marker === "next" ? null : "next" });
  show();
  await screen.findByText("No clusters in the loaded pages");
  await click("Load more");
  await screen.findByText("No clusters");
});

it("reads the steps and the instances only when their tab opens", async () => {
  show();
  await click("name of j-1");
  await screen.findByText("Spark 3.5.0");
  expect(methods()).toEqual(["emr.clusters", "emr.cluster"]);
  await click("Steps");
  await screen.findByText("etl");
  await click("Instances");
  await screen.findByText("No instances");
  expect(methods()).toEqual(["emr.clusters", "emr.cluster", "emr.steps", "emr.instances"]);
  expect(callsOf("emr.steps")[0]).toMatchObject({ region: "us-east-1", clusterId: "j-1" });
});

it("does not say that a cluster has no steps while more pages exist", async () => {
  answers["emr.steps"] = ({ marker }) => (marker ? { steps: [], marker: null } : { steps: [], marker: "m" });
  show();
  await click("name of j-1");
  await click("Steps");
  await screen.findByText("No steps in the loaded pages");
  await click("Load more");
  await screen.findByText("No steps");
});

it("shows the arguments and the failure of a step", async () => {
  show();
  await click("name of j-1");
  await click("Steps");
  await click("etl");
  const valueOf = (name: string) => screen.getByText(name).nextElementSibling?.textContent;
  await screen.findByText("Failure reason");
  expect(valueOf("Failure reason")).toBe("Unknown Error.");
  expect(valueOf("Failure message")).toBe("Exit code 1");
  expect(valueOf("Failure log file")).toBe("s3://emr-logs/stderr.gz");
  expect(valueOf("Arguments")).toBe("spark-submit\netl.py");
});

it("opens the log folder of the cluster in the S3 connection of its bucket", async () => {
  const bucket = (id: string, name: string) =>
    ({ id, name: id, type: "s3", authType: "none", s3: { bucket: name, region: "us-east-1" } }) as Connection;
  setState({ connections: [bucket("other", "data"), bucket("logs", "emr-logs")] });
  show();
  await click("name of j-1");
  await click("Open logs");
  await waitFor(() => expect(state.activeTab).toBe("conn:logs"));
  const opened = vi.fn();
  onFolderRequest("logs", opened);
  await waitFor(() => expect(opened).toHaveBeenCalledWith("prod/j-1/"));
});

it("opens the log folder of a step", async () => {
  setState({ connections: [{ id: "step-logs", name: "logs", type: "s3", authType: "none", s3: { bucket: "emr-logs", region: "us-east-1" } } as Connection] });
  show();
  await click("name of j-1");
  await click("Steps");
  await click("etl");
  await click("Open step logs");
  const opened = vi.fn();
  onFolderRequest("step-logs", opened);
  await waitFor(() => expect(opened).toHaveBeenCalledWith("prod/j-1/steps/s-1/"));
});

it("filters the steps", async () => {
  answers["emr.steps"] = () => ({ steps: [step, { ...step, id: "s-2", name: "report" }], marker: null });
  show();
  await click("name of j-1");
  await click("Steps");
  await screen.findByText("etl");
  fireEvent.input(screen.getByLabelText("Filter steps"), { target: { value: "report" } });
  await waitFor(() => expect(screen.queryByText("etl")).toBeNull());
  expect(screen.getByText("report")).toBeTruthy();
});

it("gives a color to the states of EMR", () => {
  const states = ["BOOTSTRAPPING", "RUNNING", "TERMINATED", "TERMINATED_WITH_ERRORS", "CANCELLED"];
  expect(states.map(statusTone)).toEqual(["pending", "running", "neutral", "error", "neutral"]);
});

it("shows a cluster that waits for steps as ready", async () => {
  show();
  const row = (await screen.findByText("name of j-1")).closest("tr")!;
  expect(row.querySelector(".status-icon")!.classList).toContain("success");
});

const shownCluster = () => document.querySelector(".detail-header .app-id")?.textContent;
const activeFilter = () => document.querySelector(".segmented .active")?.textContent;
const isActiveList = ({ states }: Params) => (states as string[] | undefined)?.includes("RUNNING");

it("shows a requested cluster that only the list of a different filter has", async () => {
  answers["emr.clusters"] = (params) => ({ clusters: [cluster(isActiveList(params) ? "j-1" : "j-2")], marker: null });
  show();
  await click("All");
  await screen.findByText("name of j-2");
  await click("Active");
  await screen.findByText("name of j-1");
  fireEvent.input(screen.getByPlaceholderText("Filter"), { target: { value: "j-1" } });
  requestAppSelection("c", "j-2");
  await waitFor(() => expect(shownCluster()).toBe("j-2"));
  expect(activeFilter()).toBe("All");
  expect(document.querySelector("tr[data-row=j-2]")!.classList).toContain("selected");
  expect((screen.getByPlaceholderText("Filter") as HTMLInputElement).value).toBe("");
  expect(pendingAppSelection("c")).toBeUndefined();
});

it("shows a requested cluster when the view opens after the request", async () => {
  requestAppSelection("c", "j-1");
  show();
  await waitFor(() => expect(shownCluster()).toBe("j-1"));
  expect(pendingAppSelection("c")).toBeUndefined();
});

it("follows a requested cluster to a different list when its state changed after the lists loaded", async () => {
  show();
  await screen.findByText("name of j-1");
  await click("All");
  await waitFor(() => expect(callsOf("emr.clusters")).toHaveLength(2));
  await screen.findByText("name of j-1");
  cleanup();
  answers["emr.clusters"] = (params) => ({ clusters: isActiveList(params) ? [] : [cluster("j-1", "TERMINATED")], marker: null });
  await queryClient.invalidateQueries({ queryKey: ["c"] });
  requestAppSelection("c", "j-1");
  show();
  await waitFor(() => expect(shownCluster()).toBe("j-1"));
  expect(activeFilter()).toBe("All");
  expect(messages()).toEqual([]);
});

it("reports a requested cluster that no loaded list has", async () => {
  requestAppSelection("c", "j-gone");
  show();
  await waitFor(() => expect(messages()).toMatchObject([
    { kind: "info", text: "The loaded EMR lists do not have cluster j-gone." }]));
  expect(pendingAppSelection("c")).toBeUndefined();
});

it("closes the cluster after an edit of the region, but not after a rename", async () => {
  const [edited, setEdited] = createSignal(conn);
  render(() => <EmrView conn={edited()} tabKey="conn:c" />);
  await click("name of j-1");
  await screen.findByText("Copy ID");
  setEdited({ ...conn, name: "new name" });
  expect(screen.getByText("Copy ID")).toBeTruthy();
  setEdited({ ...conn, emr: { region: "eu-west-1" } });
  expect(screen.queryByText("Copy ID")).toBeNull();
});

it("opens and closes the details of a cluster", async () => {
  show();
  await screen.findByText("name of j-1");
  expect(screen.queryByRole("separator")).toBeNull();
  await click("name of j-1");
  expect(shownCluster()).toBe("j-1");
  fireEvent.click(screen.getByTitle("Close details"));
  expect(screen.queryByRole("separator")).toBeNull();
});

it("keeps the cluster open while the list of a new state filter loads", async () => {
  const all = Promise.withResolvers<unknown>();
  answers["emr.clusters"] = (params) => (isActiveList(params) ? { clusters: [cluster("j-1")], marker: null } : all.promise);
  show();
  await click("name of j-1");
  const header = document.querySelector(".detail-header");
  await click("All");
  expect(document.querySelector(".detail-header")).toBe(header);
  all.resolve({ clusters: [cluster("j-1"), cluster("j-2")], marker: null });
  await screen.findByText("name of j-2");
  expect(document.querySelector(".detail-header")).toBe(header);
});

it("shows words for the codes of the instances", async () => {
  answers["emr.instances"] = () => [{
    id: "ig-1", name: "workers", role: "CORE", market: "ON_DEMAND, SPOT", instanceTypes: ["m5.xlarge"], requested: 2, running: 2, state: "RUNNING",
  }];
  show();
  await click("name of j-1");
  await click("Instances");
  await screen.findByText("Core");
  expect(screen.getByText("On demand, spot")).toBeTruthy();
});
