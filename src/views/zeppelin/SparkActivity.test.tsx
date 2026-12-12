// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { setState } from "../../store";
import { queryClient } from "../spark/query";
import SparkActivity from "./SparkActivity";

const call = vi.hoisted(() => vi.fn());
vi.mock("../../sidecar", () => ({ callSidecar: call }));
afterEach(() => { cleanup(); queryClient.clear(); vi.useRealTimers(); });

it("only monitors the chosen application and pauses polling in hidden tabs", async () => {
  vi.useFakeTimers();
  const [active, setActive] = createSignal(true);
  setState("connections", [{ id: "s", type: "spark-history", name: "History", url: "http://localhost", authType: "none" }]);
  call.mockImplementation(async method => {
    if (method === "spark.applications") return [{ id: "a", name: "Example", attempts: [{ attemptId: "2" }] }];
    if (method === "spark.jobs") return [{ id: 12, name: "count", status: "RUNNING", stageIds: [4], numTasks: 5, numCompletedTasks: 2 }];
    return [{ id: "1", active: true, activeTasks: 3, failedTasks: 0, memoryUsed: 42 }, { id: "driver", active: true }];
  });
  const { container, getByLabelText } = render(() => <SparkActivity noteId="n" ids={[]} select={vi.fn()} active={active()} close={() => {}} />);
  expect(call).not.toHaveBeenCalled();
  fireEvent.change(getByLabelText("Spark History server"), { target: { value: "s" } });
  await vi.advanceTimersByTimeAsync(50);
  expect(call).toHaveBeenCalledTimes(1);
  fireEvent.change(getByLabelText("Running application"), { target: { value: "a" } });
  await vi.advanceTimersByTimeAsync(50);
  expect(call).toHaveBeenCalledWith("spark.jobs", expect.objectContaining({ appId: "a", attemptId: "2" }), "s");
  expect(container.textContent).toContain("Job 12: count");
  expect(container.textContent).toContain("1 active executors");
  setActive(false);
  call.mockClear();
  await vi.advanceTimersByTimeAsync(11000);
  expect(call).not.toHaveBeenCalled();
  setActive(true);
  await vi.advanceTimersByTimeAsync(11000);
  expect(call).toHaveBeenCalledTimes(3);
});

it("links jobs only when both note and paragraph IDs match and includes completed jobs in note history", async () => {
  vi.useFakeTimers();
  setState("connections", [{ id: "s", type: "spark-history", name: "History", url: "http://localhost", authType: "none" }]);
  const select = vi.fn();
  const job = { status: "RUNNING", stageIds: [2], numCompletedTasks: 1, numTasks: 4 };
  call.mockImplementation(async method => {
    if (method === "spark.applications") return [{ id: "a", name: "Example", attempts: [] }];
    if (method !== "spark.jobs") return [];
    return [
      { ...job, id: 1, jobGroup: "zeppelin|anonymous|2TEST9988|p2" },
      { ...job, id: 2, jobGroup: "zeppelin|anonymous|other|p2" },
      { ...job, id: 3, jobGroup: "zeppelin|anonymous|2TEST9988|missing" },
      { ...job, id: 4, status: "FAILED", jobGroup: "zeppelin|anonymous|2TEST9988|p1" },
    ];
  });
  const { container, getByLabelText, getByText } = render(() =>
    <SparkActivity noteId="2TEST9988" ids={["p1", "p2"]} select={select} active close={() => {}} />);
  fireEvent.change(getByLabelText("Spark History server"), { target: { value: "s" } });
  await vi.advanceTimersByTimeAsync(50);
  fireEvent.change(getByLabelText("Running application"), { target: { value: "a" } });
  await vi.advanceTimersByTimeAsync(50);
  fireEvent.click(getByText("Cell 2"));
  expect(select).toHaveBeenCalledWith("p2");
  expect(container.querySelectorAll(".note-status-link")).toHaveLength(1);
  fireEvent.click(getByText(/This note:/));
  expect(container.textContent).toContain("FAILED");
  expect(container.textContent).not.toMatch(/Job [23]:/);
});
