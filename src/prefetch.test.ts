import { describe, expect, it } from "vitest";
import { prefetchPlan } from "./views/spark/query";
import type { SparkApplication } from "./format";

function app(id: string, completed: boolean): SparkApplication {
  return { id, name: id, attempts: [{ attemptId: "1", startTime: 1, lastUpdated: 1, completed, duration: 1, sparkUser: "u" }] } as SparkApplication;
}

const COMPLETED = [
  app("a", true), app("b", true), app("c", true), app("d", true),
];

describe("prefetchPlan", () => {
  it("returns completed apps in list order excluding the selected and cached", () => {
    expect(prefetchPlan(COMPLETED, "b", new Set(), 30)).toEqual(["a", "c", "d"]);
    expect(prefetchPlan(COMPLETED, null, new Set(["a", "c"]), 30)).toEqual(["b", "d"]);
  });

  it("skips running apps", () => {
    const mixed = [app("a", true), app("r", false), app("b", true)];
    expect(prefetchPlan(mixed, null, new Set(), 30)).toEqual(["a", "b"]);
  });

  it("respects the cap", () => {
    const many = Array.from({ length: 40 }, (_, i) => app(`a${i}`, true));
    expect(prefetchPlan(many, null, new Set(), 30)).toHaveLength(30);
  });

  it("handles an empty selection and empty list", () => {
    expect(prefetchPlan([], null, new Set(), 30)).toEqual([]);
    expect(prefetchPlan(COMPLETED, "a", new Set(["b", "c", "d"]), 30)).toEqual([]);
  });
});
