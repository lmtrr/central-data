// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { setState } from "../../store";
import { queryClient } from "../spark/query";
import SparkActivity from "./SparkActivity";
import StageAnalysis from "./StageAnalysis";

const call = vi.hoisted(() => vi.fn());
vi.mock("../../sidecar", () => ({ callSidecar: call }));
afterEach(() => { cleanup(); queryClient.clear(); vi.useRealTimers(); });

it("ranks workers without the driver and distinguishes removed executors from failed tasks", async () => {
  vi.useFakeTimers();
  setState("connections", [{ id: "s", type: "spark-history", name: "History", url: "http://localhost", authType: "none" }]);
  call.mockImplementation(async method => {
    if (method === "spark.applications") return [{ id: "a", name: "Test", attempts: [] }];
    if (method !== "spark.executors") return [];
    return [
      { id: "driver", active: true, failedTasks: 99 },
      { id: "1", active: true, failedTasks: 0, memoryUsed: 90, maxMemory: 100, totalGCTime: 350 },
      { id: "2", active: false, failedTasks: 2, maxMemory: 0, removeReason: "Idle timeout" },
    ];
  });
  const { getByText, getByLabelText, container } = render(() =>
    <SparkActivity noteId="n" ids={[]} select={vi.fn()} active close={vi.fn()} />);
  fireEvent.change(getByLabelText("Spark History server"), { target: { value: "s" } });
  await vi.advanceTimersByTimeAsync(50);
  fireEvent.change(getByLabelText("Running application"), { target: { value: "a" } });
  await vi.advanceTimersByTimeAsync(50);
  fireEvent.click(getByText("Executors"));
  const first = () => container.querySelector("tbody tr")?.textContent;
  const ids = () => [...container.querySelectorAll("tbody td:first-child")].map(cell => cell.textContent);
  expect(ids()).toEqual(["2", "1"]);
  fireEvent.change(getByLabelText(/Rank executors/), { target: { value: "Storage used" } });
  expect(first()).toContain("90%");
  expect(first()).toContain("350 ms");
  fireEvent.click(getByLabelText("Removed only"));
  expect(first()).toContain("Idle timeout");
  expect(ids()).toEqual(["2"]);
});

it("keeps the selected application in the list after a poll changes it", async () => {
  vi.useFakeTimers();
  setState("connections", [{ id: "s", type: "spark-history", name: "History", url: "http://localhost", authType: "none" }]);
  let name = "Before";
  call.mockImplementation(async method => method === "spark.applications" ? [{ id: "a", name, attempts: [] }] : []);
  const { getByLabelText, getByText } = render(() =>
    <SparkActivity noteId="n" ids={[]} select={vi.fn()} active close={vi.fn()} />);
  fireEvent.change(getByLabelText("Spark History server"), { target: { value: "s" } });
  await vi.advanceTimersByTimeAsync(50);
  const list = getByLabelText("Running application") as HTMLSelectElement;
  fireEvent.change(list, { target: { value: "a" } });
  name = "After";
  await vi.advanceTimersByTimeAsync(11000);
  expect(getByText("After (a)")).toBeTruthy();
  expect(list.value).toBe("a");
});

it("keeps a slow stage refresh in flight across the next poll", async () => {
  vi.useFakeTimers();
  const slow = Promise.withResolvers<unknown>();
  call.mockReset().mockResolvedValueOnce([{ id: 1, attemptId: 0, status: "COMPLETE", executorRunTime: 100 }])
    .mockImplementation(() => slow.promise);
  const server = { id: "s", type: "spark-history", name: "History", url: "http://localhost", authType: "none" } as const;
  const { getByText } = render(() =>
    <StageAnalysis server={server} app={{ id: "a", name: "Example", attempts: [] }} active />);
  await vi.advanceTimersByTimeAsync(50);
  expect(getByText("Stage 1.0")).toBeTruthy();
  await vi.advanceTimersByTimeAsync(21000);
  slow.resolve([{ id: 2, attemptId: 0, status: "COMPLETE", executorRunTime: 500 }]);
  await vi.advanceTimersByTimeAsync(50);
  expect(call).toHaveBeenCalledTimes(2);
  expect(getByText("Stage 2.0")).toBeTruthy();
});

it("keeps the open task times mounted when a poll changes the stage", async () => {
  vi.useFakeTimers();
  let executorRunTime = 1000;
  call.mockReset().mockImplementation(async method => method === "spark.stages"
    ? [{ id: 1, attemptId: 0, status: "COMPLETE", executorRunTime }, { id: 2, attemptId: 0, status: "COMPLETE", executorRunTime: 3000 }] : []);
  const server = { id: "s", type: "spark-history", name: "History", url: "http://localhost", authType: "none" } as const;
  const { container, getByText } = render(() =>
    <StageAnalysis server={server} app={{ id: "a", name: "Example", attempts: [] }} active />);
  await vi.advanceTimersByTimeAsync(50);
  fireEvent.click(getByText("Stage 1.0"));
  await vi.advanceTimersByTimeAsync(50);
  const timing = container.querySelector(".stage-timing");
  expect(timing).toBeTruthy();
  executorRunTime = 5000;
  await vi.advanceTimersByTimeAsync(11000);
  expect(container.textContent).toContain("5.0 s");
  expect(container.querySelector(".note-status-link")?.textContent).toBe("Stage 1.0");
  expect(container.querySelector(".stage-timing")).toBe(timing);
});

it("ranks stage attempts on demand and compares successful tasks from the selected attempt", async () => {
  vi.useFakeTimers();
  const [active, setActive] = createSignal(true);
  setState("connections", [{ id: "s", type: "spark-history", name: "History", url: "http://localhost", authType: "none" }]);
  call.mockClear();
  call.mockImplementation(async method => {
    if (method === "spark.applications") return [{ id: "a", name: "Example", attempts: [{ attemptId: "4" }] }];
    if (method === "spark.stages") return [
      { id: 3, attemptId: 0, status: "COMPLETE", executorRunTime: 2000, diskBytesSpilled: 0 },
      { id: 3, attemptId: 1, status: "COMPLETE", executorRunTime: 1500, diskBytesSpilled: 2048, jvmGcTime: 250,
        shuffleFetchWaitTime: 100, shuffleWriteTime: 35000000, failureReason: "Fetch failed" },
    ];
    if (method === "spark.stage.tasks") return [
      ...[10, 20, 30, 40, 50, 350].map((duration, id) => ({ duration, id, index: id, status: "SUCCESS", executorId: "e1",
        taskMetrics: { inputMetrics: { bytesRead: id === 4 ? 100 : 10 } } })),
      { duration: 9000, status: "FAILED" }, { duration: 0, status: "SUCCESS" },
    ];
    return [];
  });
  const { container, getByLabelText, getByText, queryByText } = render(() =>
    <SparkActivity noteId="n" ids={[]} select={vi.fn()} active={active()} close={() => {}} />);
  fireEvent.change(getByLabelText("Spark History server"), { target: { value: "s" } });
  await vi.advanceTimersByTimeAsync(50);
  fireEvent.change(getByLabelText("Running application"), { target: { value: "a" } });
  await vi.advanceTimersByTimeAsync(50);
  expect(call.mock.calls.some(([m]) => m === "spark.stages")).toBe(false);
  fireEvent.click(getByText("Performance"));
  await vi.advanceTimersByTimeAsync(50);
  expect(container.querySelector("tbody tr")?.textContent).toContain("Stage 3.0");
  for (const value of ["GC time", "Shuffle fetch wait", "Shuffle write time"]) {
    fireEvent.change(getByLabelText(/Rank stages/), { target: { value } });
    expect(container.querySelector("tbody tr")?.textContent).toContain("Stage 3.1");
  }
  expect(container.querySelector("th[aria-sort=descending]")?.textContent).toContain("Write time");
  expect([...container.querySelectorAll("tbody tr:first-child td.num")].map(cell => cell.textContent))
    .toEqual(["1.5 s", "—", "—", "100 ms", "35 ms", "250 ms", "2.0 KiB", "0"]);
  expect(getByText("Fetch failed")).toBeTruthy();
  fireEvent.change(getByLabelText(/Rank stages/), { target: { value: "Disk spill" } });
  expect(queryByText("Stage 3.0")).toBeNull();
  expect(call.mock.calls.some(([m]) => m === "spark.stage.tasks")).toBe(false);
  fireEvent.click(getByText("Stage 3.1"));
  await vi.advanceTimersByTimeAsync(50);
  expect(call).toHaveBeenCalledWith("spark.stage.tasks", expect.objectContaining({
    appId: "a", attemptId: "4", stageId: "3", stageAttemptId: "1",
  }), "s");
  expect(container.textContent).toContain("Median 35 ms");
  expect(container.textContent).toContain("Possible skew: partition 4 read 100 B");
  expect(container.textContent).toContain("task 5 on executor e1");
  expect(container.textContent).toContain("10.0x median");
  expect(container.textContent).toContain("uneven partitions");
  setActive(false);
  call.mockClear();
  await vi.advanceTimersByTimeAsync(11000);
  expect(call).not.toHaveBeenCalled();
});

it("only monitors the chosen application and pauses polling in hidden tabs", async () => {
  vi.useFakeTimers();
  const [active, setActive] = createSignal(true);
  setState("connections", [{ id: "s", type: "spark-history", name: "History", url: "http://localhost", authType: "none" }]);
  call.mockImplementation(async method => {
    if (method === "spark.applications") return [{ id: "a", name: "Example", attempts: [{ attemptId: "2" }] }];
    if (method === "spark.jobs") return [{ id: 12, name: "count", status: "RUNNING", stageIds: [4], numTasks: 9, numCompletedTasks: 2, numSkippedTasks: 4 }];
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
  expect(container.textContent).toContain("12: count");
  expect(container.textContent).toContain("2 of 5");
  expect(container.querySelector(".metric")?.textContent).toBe("Active executors1");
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
  expect(container.textContent).toContain("Failed");
  expect([...container.querySelectorAll("tbody td:nth-child(2)")].map(cell => cell.textContent)).toEqual(["4: ", "1: "]);
});
