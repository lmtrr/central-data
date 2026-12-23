import { describe, expect, it } from "vitest";
import { prefetchPlan as planOf } from "./views/spark/query";
import type { SparkApplication } from "./format";

function app(id: string, completed: boolean): SparkApplication {
  return { id, name: id, attempts: [{ attemptId: "1", startTime: 1, lastUpdated: 1, completed, duration: 1, sparkUser: "u" }] };
}

const prefetchPlan = (...args: Parameters<typeof planOf>) => planOf(...args).map((a) => a.id);

const COMPLETED = ["a", "b", "c", "d", "e"].map((id) => app(id, true));

describe("prefetchPlan", () => {
  it("returns only the neighbors of the selected application, the next one first", () => {
    expect(prefetchPlan(COMPLETED, "c", new Set())).toEqual(["d", "b"]);
    expect(prefetchPlan(COMPLETED, "a", new Set())).toEqual(["b"]);
  });

  it("skips running and cached applications", () => {
    expect(prefetchPlan([app("a", true), app("b", true), app("r", false)], "b", new Set())).toEqual(["a"]);
    expect(prefetchPlan(COMPLETED, "c", new Set(["d"]))).toEqual(["b"]);
  });

  it("returns nothing when the list does not have the selected application", () => {
    expect(prefetchPlan(COMPLETED, "x", new Set())).toEqual([]);
  });
});
