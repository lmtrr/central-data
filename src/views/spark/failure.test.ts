import { expect, it } from "vitest";
import { errorSummary } from "./failure";

it("shows the cause of a Python error and the first line of a Java error", () => {
  const python = [
    "Job aborted due to stage failure: org.apache.spark.api.python.PythonException: Traceback (most recent call last):",
    '  File "worker.py", line 1247, in main', "    process()", "ValueError: bad record", "", "\tat org.apache.spark.Task",
  ].join("\n");
  expect(errorSummary(python)).toBe("ValueError: bad record");
  expect(errorSummary("java.lang.OutOfMemoryError: Java heap space\n\tat a.B.c")).toBe("java.lang.OutOfMemoryError: Java heap space");
});
