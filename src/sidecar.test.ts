import { beforeEach, describe, expect, it, vi } from "vitest";
import { callSidecar } from "./sidecar";
import { clearMessages, currentMessage, messages, reportError } from "./status";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

it.each([
  ["-32000: HTTP 403", "HTTP 403"],
  ["-32602: The topic a does not exist", "The topic a does not exist"],
  // The transfers find a stop with this code.
  ["-32011: The transfer was stopped.", "-32011: The transfer was stopped."],
  // The log viewer finds missing YARN logs with this code.
  ["-32010: The node did not give the logs.", "-32010: The node did not give the logs."],
  ["The sidecar stopped", "The sidecar stopped"],
])("removes the code of the protocol from the error %s", async (reason, text) => {
  invoke.mockRejectedValue(reason);
  await expect(callSidecar("a.b", {})).rejects.toBe(text);
});

describe("the message of a lost connection", () => {
  const CONNECT_FAILURE = "Cannot connect to http://rm1:8088/ws/v1/cluster/info";
  const REACH_FAILURE = "Cannot reach rm1:8088. The connection closed without an answer.";

  const failCall = async (method: string, text: string, params = {}) => {
    invoke.mockRejectedValueOnce(`-32000: ${text}`);
    await callSidecar(method, params, "c1").catch(reportError);
  };
  const succeedCall = async (method: string, connectionId: string, params = {}) => {
    invoke.mockResolvedValueOnce(null);
    await callSidecar(method, params, connectionId);
  };

  beforeEach(clearMessages);

  it("is read after the same call succeeds, also when the call failed with more than one text", async () => {
    await failCall("yarn.apps", CONNECT_FAILURE);
    await failCall("yarn.apps", REACH_FAILURE);
    await succeedCall("yarn.apps", "c1");
    expect(messages().map(({ text, live }) => [text, live])).toEqual([[CONNECT_FAILURE, false], [REACH_FAILURE, false]]);
  });

  it.each([
    ["a different method", "yarn.history", "c1"],
    ["a different connection", "yarn.apps", "c2"],
  ])("stays live after a success of %s", async (_name, method, connectionId) => {
    await failCall("yarn.apps", CONNECT_FAILURE);
    await succeedCall(method, connectionId);
    expect(currentMessage()?.text).toBe(CONNECT_FAILURE);
  });

  it("stays live after a success of the same method for a different item", async () => {
    await failCall("hdfs.download", CONNECT_FAILURE, { path: "/a.csv", transferId: "1" });
    await succeedCall("hdfs.download", "c1", { path: "/b.csv", transferId: "2" });
    expect(currentMessage()?.text).toBe(CONNECT_FAILURE);
  });

  it.each([
    ["hdfs.download", { path: "/a.csv", transferId: "1" }, { transferId: "2", path: "/a.csv" }],
    ["hdfs.upload", { path: "/a.csv", overwrite: false }, { path: "/a.csv", overwrite: true }],
    ["zeppelin.paragraph.update", { paragraphId: "a", text: "x", title: "", expected: { text: "", title: "" } },
      { paragraphId: "a", text: "xy", title: "T", expected: { text: "x", title: "" } }],
    ["spark.applications", { minDate: 1, limit: 100 }, { minDate: 2, limit: 100 }],
    ["yarn.log", { file: "stderr", byteLength: 10, offset: 10 }, { file: "stderr", byteLength: 10, offset: 20 }],
    ["yarn.version", { baseUrl: "http://old:8088", timeoutSec: 5 }, { baseUrl: "http://new:8088", timeoutSec: 30 }],
    ["hdfs.download", { path: "/a.csv", dest: "/tmp/a.csv" }, { path: "/a.csv", dest: "/tmp/b.csv" }],
  ])("is read after a new try of %s with other values for the same item", async (method, first, next) => {
    await failCall(method, CONNECT_FAILURE, first);
    await succeedCall(method, "c1", next);
    expect(currentMessage()).toBeUndefined();
  });

  it("does not include other errors, which stay live after a success", async () => {
    await failCall("yarn.apps", "HTTP 403");
    await succeedCall("yarn.apps", "c1");
    expect(currentMessage()?.text).toBe("HTTP 403");
  });
});
