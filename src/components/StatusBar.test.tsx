// @vitest-environment jsdom
import { afterEach, describe, expect, it, beforeEach, vi } from "vitest";
import { createSignal } from "solid-js";
import { render, screen, fireEvent, cleanup } from "@solidjs/testing-library";
import StatusBar from "./StatusBar";
import { registerTabStatus } from "../breadcrumb";
import { setState } from "../store";
import {
  clearMessages, endTask, messages, reportError, reportSuccess, startTask, tasks, trackLoading, updateTask,
} from "../status";

beforeEach(() => {
  cleanup();
  clearMessages();
  tasks().forEach((t) => endTask(t.id));
  setState({ activeTab: null });
});
afterEach(() => vi.useRealTimers());

const bar = (container: HTMLElement) => container.querySelector(".status-bar")!;
const progressBar = () => screen.getByRole("progressbar");

describe("messages in the status bar", () => {
  it("shows the newest message on one line with its full text as a tooltip", () => {
    const { container } = render(() => <StatusBar />);
    expect(container.querySelector(".sb-current")).toBeNull();
    reportError("-32000: Cannot connect to http://almond:9864/webhdfs/v1/yarn-logs");
    const current = container.querySelector(".sb-current")!;
    expect(current.querySelector(".status-icon.error svg")).toBeTruthy();
    expect(current.querySelector(".sb-text")!.textContent).toBe("-32000: Cannot connect to http://almond:9864/webhdfs/v1/yarn-logs");
    expect(current.querySelector("button")!.getAttribute("title")).toContain("Cannot connect");
    expect(container.querySelector(".toast")).toBeNull();
  });

  it("counts the unread errors, and Dismiss removes an error from the bar but not from the list", () => {
    const { container } = render(() => <StatusBar />);
    reportError("first");
    reportError("second");
    reportSuccess("done");
    expect(container.querySelector(".sb-badge")!.textContent).toBe("2");
    fireEvent.click(screen.getByTitle("Dismiss"));
    fireEvent.click(screen.getByTitle("Dismiss"));
    expect(container.querySelector(".sb-current .sb-text")!.textContent).toBe("first");
    expect(container.querySelector(".sb-badge")!.textContent).toBe("1");
    fireEvent.click(screen.getByTitle("Dismiss"));
    expect(container.querySelector(".sb-current")).toBeNull();
    expect(container.querySelector(".sb-badge")).toBeNull();
    expect(messages().length).toBe(3);
  });
});

describe("notification panel", () => {
  it("opens from the bell, lists the newest message first, and marks the messages as read", () => {
    const { container } = render(() => <StatusBar />);
    reportError("old error");
    reportSuccess("new success");
    fireEvent.click(screen.getByTitle("Notifications"));
    const panel = screen.getByRole("dialog");
    expect([...panel.querySelectorAll(".sp-text")].map((el) => el.textContent)).toEqual(["new success", "old error"]);
    expect(container.querySelector(".sb-current")).toBeNull();
    expect(container.querySelector(".sb-badge")).toBeNull();
  });

  it("opens from the message, and closes on Escape and on a click outside", () => {
    const { container } = render(() => <><div data-testid="outside" /><StatusBar /></>);
    reportError("boom");
    fireEvent.click(screen.getByTitle("boom"));
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole("dialog"));
    fireEvent.mouseDown(bar(container));
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByTitle("Notifications"));
    fireEvent.mouseDown(screen.getByTestId("outside"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("has the focus while it is open, and then gives it back to the bell", () => {
    render(() => <StatusBar />);
    const bell = screen.getByTitle("Notifications");
    bell.focus();
    fireEvent.click(bell);
    expect(document.activeElement).toBe(screen.getByRole("dialog"));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(document.activeElement).toBe(bell);
  });

  it("removes one message, and Clear all removes all messages", () => {
    render(() => <StatusBar />);
    reportError("a");
    reportError("b");
    fireEvent.click(screen.getByTitle("Notifications"));
    fireEvent.click(screen.getAllByTitle("Remove")[0]);
    expect(messages().map((m) => m.text)).toEqual(["a"]);
    fireEvent.click(screen.getByText("Clear all"));
    expect(messages()).toEqual([]);
    expect(screen.getByText("No notifications")).toBeTruthy();
    expect((screen.getByText("Clear all") as HTMLButtonElement).disabled).toBe(true);
  });

  it("lists each task that runs", () => {
    render(() => <StatusBar />);
    startTask("Uploading 2 files to /data…", 0.5);
    startTask('Downloading "big.parquet"…');
    fireEvent.click(screen.getByTitle("Notifications"));
    const rows = [...screen.getByRole("dialog").querySelectorAll(".sp-task")];
    expect(rows.map((row) => row.querySelector(".sb-text")!.textContent)).toEqual(["Uploading 2 files to /data…", 'Downloading "big.parquet"…']);
    expect(rows[0].querySelector(".progress-bar")!.getAttribute("aria-valuenow")).toBe("50");
    expect(rows[1].querySelector(".progress-bar.indeterminate")).toBeTruthy();
  });
});

describe("progress in the status bar", () => {
  it("shows a bar with no value for a task of unknown duration, and a percent value when the task has one", () => {
    const { container } = render(() => <StatusBar />);
    expect(screen.queryByRole("progressbar")).toBeNull();
    const id = startTask("Uploading 2 files to /data…");
    expect(container.querySelector(".sb-activity .sb-text")!.textContent).toBe("Uploading 2 files to /data…");
    expect(progressBar().classList.contains("indeterminate")).toBe(true);
    expect(progressBar().hasAttribute("aria-valuenow")).toBe(false);
    updateTask(id, { progress: 0.5 });
    expect(progressBar().classList.contains("indeterminate")).toBe(false);
    expect(progressBar().getAttribute("aria-valuenow")).toBe("50");
    expect((progressBar().querySelector(".fill") as HTMLElement).style.width).toBe("50%");
    expect(container.querySelector(".sb-activity")!.textContent).toContain("50%");
    endTask(id);
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("shows the newest task and the number of the other tasks", () => {
    const { container } = render(() => <StatusBar />);
    startTask("first");
    startTask("second");
    startTask("third");
    expect(container.querySelector(".sb-activity .sb-text")!.textContent).toBe("third");
    expect(container.querySelector(".sb-activity")!.textContent).toContain("+2");
  });

  it("stops a task from the bar or from the panel, and only a task that can stop has the button", () => {
    render(() => <StatusBar />);
    const stopUpload = vi.fn();
    const stopDownload = vi.fn();
    startTask("Uploading…", undefined, stopUpload);
    const download = startTask("Downloading…", undefined, stopDownload);
    fireEvent.click(screen.getByRole("button", { name: "Stop: Downloading…" }));
    expect(stopDownload).toHaveBeenCalledOnce();
    updateTask(download, { label: "Downloading… 1 B" });
    expect(screen.getByTitle("Stopping…")).toBeTruthy();
    expect((screen.getByTitle("Stop") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTitle("Notifications"));
    fireEvent.click(screen.getByRole("button", { name: "Stop: Uploading…" }));
    expect(stopUpload).toHaveBeenCalledOnce();
    tasks().forEach((t) => endTask(t.id));
    startTask("Importing…");
    expect(screen.queryByTitle("Stop")).toBeNull();
  });

  it("shows a loading indicator for a view that loads slowly, and a task replaces it", () => {
    vi.useFakeTimers();
    const [viewLoads, setViewLoads] = createSignal(true);
    const { container } = render(() => { trackLoading(viewLoads); return <StatusBar />; });
    const activityText = () => container.querySelector(".sb-activity .sb-text")?.textContent;
    vi.advanceTimersByTime(299);
    expect(activityText()).toBeUndefined();
    vi.advanceTimersByTime(1);
    expect(activityText()).toBe("Loading…");
    expect(progressBar().classList.contains("indeterminate")).toBe(true);
    const id = startTask("Uploading 1 file to /data…");
    expect(activityText()).toBe("Uploading 1 file to /data…");
    endTask(id);
    expect(activityText()).toBe("Loading…");
    setViewLoads(false);
    expect(activityText()).toBeUndefined();
  });

  it("shows no loading indicator for a view that loads fast", () => {
    vi.useFakeTimers();
    const [viewLoads, setViewLoads] = createSignal(true);
    const { container } = render(() => { trackLoading(viewLoads); return <StatusBar />; });
    vi.advanceTimersByTime(200);
    setViewLoads(false);
    vi.advanceTimersByTime(1000);
    expect(container.querySelector(".sb-activity")).toBeNull();
  });
});

describe("status of the active tab", () => {
  it("shows the status that the active tab registers", () => {
    registerTabStatus("note:a", <span class="note-status">Error in paragraph 2</span>);
    const { container } = render(() => <StatusBar />);
    expect(bar(container).querySelector(".note-status")).toBeNull();
    setState({ activeTab: "note:a" });
    expect(bar(container).querySelector(".note-status")!.textContent).toBe("Error in paragraph 2");
    setState({ activeTab: "note:b" });
    expect(bar(container).querySelector(".note-status")).toBeNull();
    registerTabStatus("note:a", null);
  });
});
