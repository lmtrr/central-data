import { expect, it } from "vitest";
import { failureDetails, historyLinks } from "./failure";

function failure(data: string) {
  return failureDetails({ code: "ERROR", msg: [{ type: "TEXT", data }] })!;
}

it("shows the deepest cause and builds Spark History links with the stage attempt", () => {
  const details = failure("application_123_0042 Job 2 failed in stage 7.3\nCaused by: SparkException\nCaused by: bad column\n  at stack");
  expect(details.cause).toBe("bad column");
  expect(historyLinks("https://spark.test/proxy/", details).map(l => l.url)).toEqual([
    "https://spark.test/proxy/history/application_123_0042/",
    "https://spark.test/proxy/history/application_123_0042/jobs/job/?id=2",
    "https://spark.test/proxy/history/application_123_0042/stages/stage/?id=7&attempt=3",
  ]);
});

it("does not guess an application when more than one appears in the error", () => {
  expect(historyLinks("https://spark.test", failure("application_1_1 application_1_2 Stage 1"))).toEqual([]);
});

it("shows the last Python exception without terminal colors or HTML output", () => {
  const details = failureDetails({ code: "ERROR", msg: [
    { data: "Traceback\n\u001b[31mValueError: bad input\u001b[0m" }, { type: "HTML", data: "Caused by: ignored" },
  ] });
  expect(details?.cause).toBe("ValueError: bad input");
});
