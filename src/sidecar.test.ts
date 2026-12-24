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

  const failCall = async (method: string, text: string) => {
    invoke.mockRejectedValueOnce(`-32000: ${text}`);
    await callSidecar(method, {}, "c1").catch(reportError);
  };
  const succeedCall = async (method: string, connectionId: string) => {
    invoke.mockResolvedValueOnce(null);
    await callSidecar(method, {}, connectionId);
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

  it("does not include other errors, which stay live after a success", async () => {
    await failCall("yarn.apps", "HTTP 403");
    await succeedCall("yarn.apps", "c1");
    expect(currentMessage()?.text).toBe("HTTP 403");
  });
});
