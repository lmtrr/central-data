import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dispatchSidecarNotification } from "./sidecarEvents";
import { clearMessages, endTask, messages, stopTask, taskLabel, tasks } from "./status";
import { downloadFile } from "./transfer";

const call = vi.hoisted(() => vi.fn());
const listen = vi.hoisted(() => vi.fn());
vi.mock("./sidecar", () => ({ callSidecar: call }));
vi.mock("@tauri-apps/api/event", () => ({ listen }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: async () => "/tmp/a.csv" }));

const MIB = 1024 * 1024;
let answer: PromiseWithResolvers<unknown>;
let cancelAnswers: boolean[];

beforeEach(() => {
  answer = Promise.withResolvers();
  cancelAnswers = [true];
  listen.mockResolvedValue(() => {});
  call.mockImplementation((method: string) =>
    method === "transfer.cancel" ? Promise.resolve({ stopped: cancelAnswers.shift() }) : answer.promise);
});
afterEach(() => {
  vi.useRealTimers();
  tasks().forEach((t) => endTask(t.id));
  clearMessages();
  vi.clearAllMocks();
});

const callsOf = (method: string) => call.mock.calls.filter(([m]) => m === method);
const transferId = () => callsOf("s3.download")[0][1].transferId as string;
const progress = (id: string, done: number, total: number | null) =>
  dispatchSidecarNotification({ method: "transfer.progress", params: { id, done, total } });

async function withDownload(during: () => Promise<void> | void, settle: () => void) {
  const done = downloadFile("a.csv", { method: "s3.download", params: { key: "a.csv" }, connectionId: "c" });
  await vi.waitFor(() => expect(callsOf("s3.download")).toHaveLength(1));
  await during();
  settle();
  await done;
}

it("shows the amounts and the fraction of its own transfer, and ends the task with the call", async () => {
  await withDownload(() => {
    expect(callsOf("s3.download")[0]).toEqual(
      ["s3.download", { key: "a.csv", dest: "/tmp/a.csv", transferId: expect.any(String) }, "c"]);
    progress("other", MIB, 2 * MIB);
    expect(tasks()).toMatchObject([{ label: 'Downloading "a.csv"…', progress: undefined }]);
    progress(transferId(), MIB, 4 * MIB);
    expect(tasks()).toMatchObject([{ label: 'Downloading "a.csv"… 1.0 MiB of 4.0 MiB', progress: 0.25 }]);
    progress(transferId(), 2 * MIB, null);
    expect(tasks()).toMatchObject([{ label: 'Downloading "a.csv"… 2.0 MiB', progress: undefined }]);
    progress(transferId(), 0, 0);
    expect(tasks()[0].progress).toBeUndefined();
  }, () => answer.resolve({ bytes: 5 }));
  expect(tasks()).toEqual([]);
  expect(messages().map((m) => m.text)).toEqual(["Saved 5 B to /tmp/a.csv"]);
});

it.each([
  ["-32011: The transfer was stopped.", 'Stopped the download of "a.csv"'],
  ["-32011: The transfer was stopped. The partial file was removed.", 'Stopped the download of "a.csv". The partial file was removed.'],
])("reports the stop %s as information", async (error, text) => {
  await withDownload(() => {
    stopTask(tasks()[0].id);
    expect(taskLabel(tasks()[0])).toBe("Stopping…");
    expect(callsOf("transfer.cancel")).toEqual([["transfer.cancel", { id: transferId() }]]);
  }, () => answer.reject(error));
  expect(messages().map((m) => [m.kind, m.text])).toEqual([["info", text]]);
  expect(tasks()).toEqual([]);
});

it("asks again for the stop when the sidecar does not know the transfer yet", async () => {
  cancelAnswers = [false, true];
  await withDownload(async () => {
    vi.useFakeTimers();
    stopTask(tasks()[0].id);
    await vi.advanceTimersByTimeAsync(5000);
    expect(callsOf("transfer.cancel")).toHaveLength(2);
    vi.useRealTimers();
  }, () => answer.reject("-32011: The transfer was stopped."));
});

it("reports the exit of the sidecar as an error and ends the task", async () => {
  await withDownload(() => {}, () => answer.reject("sidecar process exited"));
  expect(messages().map((m) => [m.kind, m.text])).toEqual([["error", "sidecar process exited"]]);
  expect(tasks()).toEqual([]);
});

it("downloads without progress when the app cannot listen to the sidecar", async () => {
  vi.resetModules();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  listen.mockRejectedValue(new Error("no events"));
  answer.resolve({ bytes: 5 });
  const fresh = await import("./transfer");
  await fresh.downloadFile("a.csv", { method: "s3.download", params: {}, connectionId: "c" });
  expect(callsOf("s3.download")).toHaveLength(1);
  expect(console.warn).toHaveBeenCalled();
});
