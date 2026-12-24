import { describe, expect, it } from "vitest";
import { findInsights } from "./insights";
import type { ExecutorSummary, StageData } from "./types";

const MB = 1024 * 1024;
const stage = (extra: Partial<StageData> = {}): StageData => ({
  id: 3, attemptId: 0, name: "count", status: "COMPLETE", numTasks: 10, numCompleteTasks: 10, numFailedTasks: 0,
  executorRunTime: 60_000, executorCpuTime: 0, jvmGcTime: 0, diskBytesSpilled: 0,
  inputBytes: 0, outputBytes: 0, shuffleReadBytes: 0, shuffleWriteBytes: 0, ...extra,
});
const executor = (id: string, removeReason?: string) => ({ id, active: !removeReason, removeReason }) as ExecutorSummary;

describe("findInsights", () => {
  it("finds nothing in a healthy application", () => {
    expect(findInsights([stage()], [executor("1"), executor("2", "Executor killed by driver.")])).toEqual([]);
  });

  it.each<[string, Partial<StageData>, RegExp]>([
    ["failed tasks that ran again", { numFailedTasks: 1 }, /^1 failed task$/],
    ["spill to disk", { diskBytesSpilled: 300 * MB }, /spill to disk/],
    ["too much shuffle data for each task", { shuffleReadBytes: 10_000 * MB }, /shuffle data for each task/],
    ["a long garbage collection", { jvmGcTime: 15_000 }, /^25% of the task time/],
    ["many small tasks", { numTasks: 5000, numCompleteTasks: 5000 }, new RegExp(`^${(5000).toLocaleString()} tasks with an average of`)],
  ])("finds %s", (_name, extra, title) => {
    expect(findInsights([stage(extra)], [])).toEqual([
      expect.objectContaining({ level: "warn", stageId: 3, title: expect.stringMatching(title) }),
    ]);
  });

  it("tells that a later attempt of a failed stage completed", () => {
    const failed = stage({ status: "FAILED", failureReason: "FetchFailed" });
    expect(findInsights([stage({ attemptId: 1 }), failed], [])).toEqual([
      expect.objectContaining({ level: "warn", attemptId: 0, title: "An attempt of the stage failed, and a later one completed" }),
    ]);
  });

  it("puts failed stages and lost executors before the other findings", () => {
    const found = findInsights(
      [stage({ numFailedTasks: 2 }), stage({ id: 4, status: "FAILED", failureReason: "Job aborted\nat x" })],
      [executor("7", "Container killed by YARN for exceeding memory limits.\nmore")]);
    expect(found.map((i) => i.title)).toEqual(["Executor 7 was lost", "The stage failed", "2 failed tasks"]);
    expect(found.map((i) => i.advice).slice(0, 2))
      .toEqual(["Container killed by YARN for exceeding memory limits.", "Job aborted"]);
  });
});
