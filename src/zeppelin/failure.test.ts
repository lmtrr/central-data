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

it("omits ambiguous job and stage links while keeping the application", () => {
  const details = failure("application_1_2 Job 2 Stage 7.0\nJob 4 Stage 7.1");
  expect(historyLinks("https://spark.test", details).map(link => link.label)).toEqual(["application_1_2"]);
});

it("keeps repeated references to the same stage and job", () => {
  const details = failure("application_1_2 Job 2 Stage 7\nJob 2 Stage 7.0");
  expect(historyLinks("https://spark.test", details).map(link => link.label)).toEqual(["application_1_2", "Job 2", "Stage 7.0"]);
});

it("maps a Scala console error by unique source text, not the wrapper line number", () => {
  const results = { code: "ERROR", msg: [{ data: "<console>:57: error: not found: value x\n       val y = x\n               ^" }] };
  const source = "%spark\nval y = x";
  expect(failureLine(results, source)).toEqual({ number: 2, from: 7, to: 16 });
  expect(failureLine(results, source + "\nval y = x")).toBeUndefined();
  expect(failureLine(results, "%spark\nval y = 1")).toBeUndefined();
});

it("handles colored Python failures and Windows line endings", () => {
  expect(failureLine({ code: "ERROR", msg: [{ data: "\x1b[31mFail to execute line 2: bad()\x1b[0m\r\n" }] },
    "%pyspark\nbad()")?.number).toBe(2);
});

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

it("shows the error of a shell command and not its earlier output", () => {
  expect(failure("before\nls: /missing: No such file or directory\nExitValue: 1").cause).toBe("ls: /missing: No such file or directory");
});

it.each([
  ["the deepest line of the cell", "%python\n\nimport json\ndef g():\n    json.loads('{')\n\ng()", `/tmp/ipykernel_344/1.py in <module>
      4 \n----> 5 g()\n
/tmp/ipykernel_344/1.py in g()
      2 def g():\n----> 3     json.loads('{')\n
/lib/python3.7/json/__init__.py in loads(s)
--> 348         return _default_decoder.decode(s)`, 5],
  ["a syntax error", "%python\ny = 2\ndef f(:\n  pass", "  File \"/tmp/ipykernel_344/1.py\", line 2\n    def f(:\n          ^\nSyntaxError: invalid syntax", 3],
  ["a syntax error of a new IPython version", "%python\ny = 2\ndef f(:\n  pass", "  Cell In[1], line 2\n    def f(:\n          ^\nSyntaxError: invalid syntax", 3],
  ["code on the line of the directive", "%python raise KeyError('k')", "----> 1 raise KeyError('k')", 1],
  ["only a line that is not in the cell", "%python.sql\nselect * from", "-> 1901     cursor, statement, parameters, context", undefined],
])("maps an IPython error to %s", (_case, source, data, number) => {
  expect(failureLine({ code: "ERROR", msg: [{ data }] }, source)?.number).toBe(number);
});

it.each([
  ["Exception: boom", "Exception: boom"],
  ["ConnectTimeout: 10 s", "ConnectTimeout: 10 s"],
  ["KeyboardInterrupt", "KeyboardInterrupt"],
])("names the Python exception %s", (last, cause) => {
  expect(failure(`-----\n${last.split(":")[0]}      Traceback (most recent call last)\n----> 1 f()\n\n${last}`).cause).toBe(cause);
});

it("names a Python exception without Error in its name, not the first output line", () => {
  expect(failure("line 0\nKeyboardInterrupt        Traceback (most recent call last)\n----> 5 time.sleep(1)\n\nKeyboardInterrupt: ").cause).toBe("KeyboardInterrupt");
});

it("names the exit of an IPython cell, not the hint before it", () => {
  expect(failure("An exception has occurred, use %tb to see the full traceback.\n\nSystemExit: 1").cause).toBe("SystemExit: 1");
});

const FRAME = 'Traceback (most recent call last):\n  File "job.py", line 3, in <module>\n    run()\n';

it.each([
  ["a printed error line", `ValueError: row 7 skipped\n${FRAME}KeyboardInterrupt`],
  ["the first exception of a chain",
    `${FRAME}KeyError: 'a'\n\nDuring handling of the above exception, another exception occurred:\n\n${FRAME}KeyboardInterrupt: `],
])("names the last Python exception and not %s", (_case, data) => {
  expect(failure(data).cause).toBe("KeyboardInterrupt");
});

it.each([
  ["a later error after a handled exception",
    `${FRAME}KeyError: 'a'\norg.apache.kafka.common.errors.TimeoutException: no broker\nExitValue: 1`,
    "org.apache.kafka.common.errors.TimeoutException: no broker"],
  ["the exception and not a log line before it", `${FRAME}WARNING: from a thread\nKeyboardInterrupt: stop`, "KeyboardInterrupt: stop"],
  ["the exception after a progress bar", `  0%|   | 0/10 [00:00<?, ?it/s]${FRAME}KeyboardInterrupt`, "KeyboardInterrupt"],
])("names %s", (_case, data, cause) => {
  expect(failure(data).cause).toBe(cause);
});

it.each([
  ["RuntimeError: 2 rows failed", "ValueError: bad date in row 1\nTypeError: bad type in row 7"],
  ["ZeroDivisionError: division by zero", "\nJVM stacktrace:\norg.apache.spark.SparkException: Job aborted"],
])("names the exception %s and not an error in its message", (cause, rest) => {
  expect(failure(`${FRAME}${cause}\n${rest}`).cause).toBe(cause);
});

it("shows the first line of a Python message with more than one line", () => {
  expect(failure(`${FRAME}requests.exceptions.ConnectTimeout: 10 s\nhost: db1`).cause)
    .toBe("requests.exceptions.ConnectTimeout: 10 s");
});

it.each([
  ["with a traceback", `${FRAME}ValueError: `],
  ["without a traceback", "output\nValueError:"],
])("removes the colon of a Python exception that has no message, %s", (_case, data) => {
  expect(failure(data).cause).toBe("ValueError");
});

it("shows only the last state of a shell error line after a progress bar", () => {
  expect(failure("\r 10%\r 50%\rcurl: (22) error 404\nExitValue: 22").cause).toBe("curl: (22) error 404");
});
