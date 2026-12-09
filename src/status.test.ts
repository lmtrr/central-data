import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoot, createSignal } from "solid-js";
import {
  acknowledgeAllMessages, acknowledgeMessage, clearMessages, currentMessage, endTask, loading, messages, removeMessage,
  report, reportError, reportSuccess, runTask, startTask, tasks, trackLoading, trackTask, unreadErrorCount, updateTask,
  type TaskState,
} from "./status";

beforeEach(() => {
  vi.useFakeTimers();
  clearMessages();
  tasks().forEach((t) => endTask(t.id));
});
afterEach(() => vi.useRealTimers());

describe("messages", () => {
  it("an error stays in the status bar until the user reads it", () => {
    reportError(new Error("HTTP 500"));
    vi.advanceTimersByTime(60_000);
    expect(currentMessage()).toMatchObject({ kind: "error", text: "Error: HTTP 500" });
    expect(unreadErrorCount()).toBe(1);
    acknowledgeMessage(currentMessage()!.id);
    expect(currentMessage()).toBeUndefined();
    expect(unreadErrorCount()).toBe(0);
    expect(messages().map((m) => m.text)).toEqual(["Error: HTTP 500"]);
  });

  it("a success message leaves the status bar after a short time and stays in the list", () => {
    reportSuccess("Saved the note");
    expect(currentMessage()).toMatchObject({ kind: "success", text: "Saved the note" });
    vi.advanceTimersByTime(6000);
    expect(currentMessage()).toBeUndefined();
    expect(messages().length).toBe(1);
  });

  it("shows the newest message, and shows the unread error again after a newer message goes away", () => {
    reportError("first");
    reportSuccess("second");
    expect(currentMessage()!.text).toBe("second");
    vi.advanceTimersByTime(6000);
    expect(currentMessage()!.text).toBe("first");
  });

  it("marks all messages as read, and removes one message or all messages", () => {
    reportError("a");
    const b = report("error", "b");
    acknowledgeAllMessages();
    expect(currentMessage()).toBeUndefined();
    removeMessage(b);
    expect(messages().map((m) => m.text)).toEqual(["a"]);
    clearMessages();
    expect(messages()).toEqual([]);
  });

  it("keeps one entry for a message that repeats", () => {
    reportError("Cannot connect");
    acknowledgeAllMessages();
    reportError("Cannot connect");
    reportSuccess("Cannot connect");
    expect(messages().map((m) => m.kind)).toEqual(["error", "success"]);
    expect(unreadErrorCount()).toBe(1);
  });

  it("keeps only the newest messages in the list", () => {
    for (let i = 0; i < 105; i++) reportError(`e${i}`);
    expect(messages().length).toBe(100);
    expect(messages()[0].text).toBe("e5");
  });
});

describe("tasks", () => {
  it("a task is in the list from its start to its end, and its progress can change", () => {
    const id = startTask("Uploading 2 files to /data…");
    expect(tasks()).toEqual([{ id, label: "Uploading 2 files to /data…", progress: undefined }]);
    updateTask(id, { progress: 0.5 });
    expect(tasks()[0].progress).toBe(0.5);
    endTask(id);
    expect(tasks()).toEqual([]);
  });

  it("runTask ends the task when the work fails", async () => {
    const failed = runTask("Downloading…", () => Promise.reject(new Error("HTTP 403")));
    expect(tasks().map((t) => t.label)).toEqual(["Downloading…"]);
    await expect(failed).rejects.toThrow("HTTP 403");
    expect(tasks()).toEqual([]);
  });

  it("trackTask follows a reactive state", () => {
    const [state, setState] = createSignal<TaskState | null>(null);
    const dispose = createRoot((disposeRoot) => {
      trackTask(state);
      return disposeRoot;
    });
    expect(tasks()).toEqual([]);
    setState({ label: "Running 1/3", progress: 0.2 });
    expect(tasks()).toMatchObject([{ label: "Running 1/3", progress: 0.2 }]);
    const { id } = tasks()[0];
    setState({ label: "Running 2/3", progress: 0.6 });
    expect(tasks()).toEqual([{ id, label: "Running 2/3", progress: 0.6 }]);
    setState(null);
    expect(tasks()).toEqual([]);
    setState({ label: "Running 1/3" });
    expect(tasks().length).toBe(1);
    dispose();
    expect(tasks()).toEqual([]);
  });
});

describe("loading indicator", () => {
  it("is on while one or more trackers load", () => {
    const [first, setFirst] = createSignal(false);
    const [second, setSecond] = createSignal<boolean | undefined>(undefined);
    const dispose = createRoot((disposeRoot) => {
      trackLoading(first);
      trackLoading(second);
      return disposeRoot;
    });
    expect(loading()).toBe(false);
    setFirst(true);
    setSecond(true);
    expect(loading()).toBe(true);
    setFirst(false);
    expect(loading()).toBe(true);
    dispose();
    expect(loading()).toBe(false);
  });
});
