import { expect, it, vi } from "vitest";
import { callSidecar } from "./sidecar";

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
