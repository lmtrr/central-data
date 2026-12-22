// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import DialogHost from "../components/DialogHost";
import type { Connection } from "../connections/types";
import FlinkView from "./FlinkView";
import { queryClient } from "./spark/query";

const call = vi.hoisted(() => vi.fn());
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
afterEach(() => { cleanup(); queryClient.clear(); call.mockReset(); });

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

it("filters the jobs by state", async () => {
  open();
  await screen.findByText("Orders");
  fireEvent.click(screen.getByText("Failed", { selector: ".segmented button" }));
  await waitFor(() => expect(screen.queryByText("Orders")).toBeNull());
  screen.getByText("Payments");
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
