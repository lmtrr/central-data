import { expect, it } from "vitest";
import { failureDetails, failureLine, historyLinks } from "./failure";

it.each([
  ["%spark.sql SELECT id,\nmissing\nFROM range(3)", "SELECT id,\nmissing\nFROM range(3)\norg.apache.spark.sql.AnalysisException: bad column; line 2 pos 0;", 2],
  ["%spark.sql\nSELECT 1;\nSELECT bad FROM range(3)", "\n\nSELECT bad FROM range(3)\n[UNRESOLVED_COLUMN] bad; line 3 pos 7;", 3],
  ["%spark.sql\nSELECT bad", "SELECT bad\n[UNRESOLVED_COLUMN] bad; line 1 pos 7;", 2],
])("maps SQL errors with or without a stack trace: %s", (source, output, number) => {
  expect(failureLine({ code: "ERROR", msg: [{ data: `Error happens in sql: ${output}` }] }, source)?.number).toBe(number);
});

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
