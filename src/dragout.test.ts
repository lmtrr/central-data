import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { handleDragDownloadEvent } from "./dragout";
import { dispatchSidecarNotification } from "./sidecarEvents";
import { clearMessages, messages, stopTask, tasks } from "./status";

const call = vi.hoisted(() => vi.fn(async () => ({ stopped: true })));
vi.mock("./sidecar", () => ({ callSidecar: call }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

const SHOW_DELAY_MS = 400;
const file = { id: 1, name: "a.csv" };
const progress = (done: number) =>
  dispatchSidecarNotification({ method: "transfer.progress", params: { id: "drag-1", done, total: 1024 } });

beforeEach(() => vi.useFakeTimers());
afterEach(() => { vi.useRealTimers(); clearMessages(); vi.clearAllMocks(); });

it("shows the progress of a dragged file, and a stop is not an error", () => {
  handleDragDownloadEvent({ ...file, state: "started", transferId: "drag-1" });
  progress(256);
  expect(tasks()).toEqual([]);
  vi.advanceTimersByTime(SHOW_DELAY_MS);
  expect(tasks()).toMatchObject([{ label: 'Downloading "a.csv"… 256 B of 1.0 KiB', progress: 0.25 }]);
  progress(512);
  expect(tasks()[0].progress).toBe(0.5);
  stopTask(tasks()[0].id);
  expect(call).toHaveBeenCalledWith("transfer.cancel", { id: "drag-1" });
  handleDragDownloadEvent({ ...file, state: "failed", error: "-32011: The transfer was stopped." });
  expect(tasks()).toEqual([]);
  expect(messages().map((m) => [m.kind, m.text])).toEqual([["info", 'Stopped the download of "a.csv"']]);
});

it("shows a dragged note without a stop, and reports its failure as an error", () => {
  handleDragDownloadEvent({ ...file, state: "started" });
  vi.advanceTimersByTime(SHOW_DELAY_MS);
  expect(tasks()).toMatchObject([{ label: 'Downloading "a.csv"…', stop: undefined }]);
  handleDragDownloadEvent({ ...file, state: "failed", error: "-32000: HTTP 403" });
  expect(messages().map((m) => [m.kind, m.text])).toEqual([["error", 'Could not download "a.csv": -32000: HTTP 403']]);
});
