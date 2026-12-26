// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { createSignal } from "solid-js";
import { cleanup, fireEvent, render, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Connection } from "../../connections/types";
import { headerActions } from "../../breadcrumb";
import { dispatchSidecarNotification } from "../../sidecarEvents";
import { messages } from "../../status";
import { setState } from "../../store";
import { queryClient } from "../spark/query";
import ZeppelinView from "./ZeppelinView";

const api = vi.hoisted(() => vi.fn());
vi.mock("../../sidecar", () => ({ callSidecar: api }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

const connection = { id: "local", name: "Test", type: "zeppelin", url: "http://localhost" } as Connection;
const STARTED = "Dec 23, 2026, 2:00:00 PM";
const FINISHED = "Dec 23, 2026, 2:00:04 PM";
const START_MS = new Date(2026, 11, 23, 14).getTime();
const SECOND = 1000;
const HOUR = 3_600_000;
const FRAME = 20;
const cell = { id: "a", text: "%spark.pyspark\ndf.show()", user: "ann" };
const collapsed = { editorHide: true, tableHide: true };

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now: START_MS }); });
afterEach(() => { cleanup(); vi.useRealTimers(); queryClient.clear(); localStorage.clear(); api.mockReset(); });

const open = (...cells: object[]) => openIn(() => true, ...cells);

async function openIn(active: () => boolean, ...cells: object[]) {
  api.mockImplementation(async method => {
    if (method === "zeppelin.note.get") return { id: "n", name: "Test", paragraphs: cells };
    if (method === "zeppelin.live.open") return { sessionId: "status" };
    return null;
  });
  const ui = render(() => <ZeppelinView conn={connection} noteId="n" tabKey="test:n" active={active()} />);
  await waitFor(() => expect(ui.container.querySelectorAll(".run-info")).toHaveLength(cells.length));
  for (const name of ["zeppelin.note.get", "zeppelin.live.open"]) {
    await vi.waitUntil(() => api.mock.calls.some(([method]) => method === name));
  }
  await Promise.all(api.mock.results.map(result => result.value));
  await new Promise(resolve => setTimeout(resolve, 0));
  const state = () => ui.container.querySelector(".run-state")!.textContent;
  return { ...ui, state };
}

const emit = (op: string, data: object) =>
  dispatchSidecarNotification({ method: "zeppelin.live.event", params: { sessionId: "status", op, data } });

it.each([
  ["FINISHED", "4.0 s · ann · 2026-12-23 14:00:04"],
  ["ERROR", "Failed · 4.0 s · ann · 2026-12-23 14:00:04"],
  ["ABORT", "Stopped · 4.0 s · ann · 2026-12-23 14:00:04"],
  ["PENDING", "Waiting to run"],
])("shows the interpreter and the run state in the title row of a cell with the status %s", async (status, text) => {
  const { container, state } = await open({ ...cell, status, dateStarted: STARTED, dateFinished: FINISHED });
  expect(container.querySelector(".ptitle-row .run-interpreter")?.textContent).toBe("spark.pyspark");
  expect(state()).toBe(text);
});

const running = { ...cell, status: "RUNNING", dateStarted: STARTED };
const change = (paragraph: object) => emit("PARAGRAPH", { paragraph });

it("counts from the local moment when it sees the cell start, at any server time", async () => {
  vi.setSystemTime(START_MS + 7 * HOUR);
  const { state } = await open({ ...cell, status: "PENDING" });
  change(running);
  expect(state()).toBe("Running 0 s");
  vi.advanceTimersByTime(65 * SECOND);
  expect(state()).toBe("Running 1 min 5 s");
});

it("shows no time for a cell that runs when the note opens", async () => {
  vi.setSystemTime(START_MS + 12 * SECOND);
  const { state } = await open(running);
  change(running);
  vi.advanceTimersByTime(3 * SECOND);
  expect(state()).toBe("Running");
});

it("shows no time for a run that started while the notebook was closed", async () => {
  const first = await open({ ...cell, status: "READY" });
  first.unmount();
  const { state } = await open(running);
  await waitFor(() => expect(state()).toMatch(/^Running/));
  expect(state()).toBe("Running");
});

it("keeps the count after a repeated event and a reload of the note, and starts it again for a new run", async () => {
  const { state } = await open({ ...cell, status: "READY" });
  change(running);
  vi.advanceTimersByTime(5 * SECOND);
  change({ ...running, dateStarted: FINISHED });
  emit("NOTE", { note: { id: "n", name: "Test", paragraphs: [running] } });
  vi.advanceTimersByTime(SECOND);
  expect(state()).toBe("Running 6 s");
  change({ ...running, status: "FINISHED" });
  change(running);
  vi.advanceTimersByTime(2 * SECOND);
  expect(state()).toBe("Running 2 s");
});

it("has a timer only while a timed cell runs in an active tab", async () => {
  const [active, setActive] = createSignal(true);
  const { state } = await openIn(active, { ...cell, status: "READY" }, { ...running, id: "b" });
  // jsdom makes an animation frame with setInterval, and the editor can have an open one.
  vi.advanceTimersByTime(FRAME);
  const idle = vi.getTimerCount();
  change(running);
  expect(vi.getTimerCount()).toBe(idle + 1);
  setActive(false);
  expect(vi.getTimerCount()).toBe(idle);
  vi.advanceTimersByTime(8 * SECOND);
  setActive(true);
  expect(state()).toBe("Running 8 s");
  change({ ...running, status: "FINISHED" });
  expect(vi.getTimerCount()).toBe(idle);
});

it("shows only the interpreter for a cell that never ran", async () => {
  const { container } = await open({ ...cell, status: "READY", dateUpdated: STARTED });
  expect(container.querySelector(".run-info")?.textContent).toBe("spark.pyspark");
});

it("shows the progress of a running cell, and no value before the server reports it", async () => {
  const { getByRole, queryByRole } = await open({ ...cell, status: "RUNNING" });
  const bar = getByRole("progressbar", { name: "Progress of cell 1" });
  expect(bar.classList.contains("indeterminate")).toBe(true);
  expect(bar.hasAttribute("aria-valuenow")).toBe(false);
  emit("PROGRESS", { id: "a", progress: 40 });
  expect(bar.classList.contains("indeterminate")).toBe(false);
  expect(bar.getAttribute("aria-valuenow")).toBe("40");
  emit("PROGRESS", { id: "other", progress: 90 });
  expect(bar.getAttribute("aria-valuenow")).toBe("40");
  emit("PARAGRAPH", { paragraph: { ...cell, status: "FINISHED" } });
  expect(queryByRole("progressbar")).toBeNull();
});

it("marks a failed cell also after the selection moves", async () => {
  const { container } = await open({ ...cell, status: "ERROR" }, { ...cell, id: "b", status: "FINISHED" });
  const [failed, other] = container.querySelectorAll(".pblock");
  fireEvent.click(other);
  expect(failed.classList.contains("failed")).toBe(true);
  expect(other.classList.contains("failed")).toBe(false);
});

it.each([["ERROR", "Failed"], ["ABORT", "Stopped"]])("shows the state and the run of a collapsed cell with the status %s", async (status, text) => {
  const { container, getByRole } = await open(
    { ...cell, status, config: collapsed, dateStarted: STARTED, dateFinished: FINISHED });
  expect(getByRole("group", { name: "Collapsed cell 1: df.show()" })).toBeTruthy();
  expect(getByRole("button", { name: "Expand cell 1" })).toBeTruthy();
  expect(container.querySelector(".pg-collapsed .cell-state svg")).toBeTruthy();
  expect(container.querySelector(".pg-collapsed .run-state")?.textContent).toContain(`${text} · 4.0 s`);
});

it("names the run button with the action and the cell number", async () => {
  const { getByRole } = await open({ ...cell, status: "FINISHED" }, { ...cell, id: "b", status: "RUNNING" });
  expect(getByRole("button", { name: "Run cell 1" })).toBeTruthy();
  expect(getByRole("button", { name: "Cancel cell 2" })).toBeTruthy();
});

it("offers to insert and join cells with their shortcuts", async () => {
  const { container } = await open({ ...cell }, { ...cell, id: "b" });
  const buttons = [...container.querySelectorAll(".pg-pill button")];
  expect(buttons.map(button => button.textContent)).toEqual(["+ Insert cell ⌃⌥B", "Join cells ⇧⌘M"]);
  expect(buttons.map(button => button.querySelector(".kbd")?.textContent)).toEqual(["⌃⌥B", "⇧⌘M"]);
});

const callsOf = (name: string) => api.mock.calls.filter(([method]) => method === name).map(([, params]) => params);
const finished = { ...cell, status: "FINISHED", dateStarted: STARTED, dateFinished: FINISHED };
const disabled = { ...finished, config: { colWidth: 6, enabled: false } };

it.each([
  ["Disable Cell", { colWidth: 6 }, false],
  ["Enable Cell", { colWidth: 6, enabled: false }, true],
])("saves the full config from the menu item %s", async (label, config, enabled) => {
  const { getByTitle, getByText } = await open({ ...finished, config });
  fireEvent.click(getByTitle("Cell actions"));
  fireEvent.click(getByText(label));
  await waitFor(() => expect(callsOf("zeppelin.paragraph.config")).toEqual([
    expect.objectContaining({ paragraphId: "a", config: { colWidth: 6, enabled } }),
  ]));
});

it.each([
  ["Totals", { colWidth: 6 }, true],
  ["", { colWidth: 6, title: true }, false],
])("saves with the title %j whether the Zeppelin page shows it", async (title, config, isShown) => {
  const { getByPlaceholderText } = await open({ ...finished, title: "Old", config });
  const input = getByPlaceholderText("Add title");
  fireEvent.input(input, { target: { value: title } });
  fireEvent.change(input);
  await waitFor(() => expect(callsOf("zeppelin.paragraph.config")).toEqual([
    expect.objectContaining({ paragraphId: "a", config: { colWidth: 6, title: isShown } }),
  ]));
});

it.each(["RUNNING", "PENDING"])("does not offer to disable a cell with the status %s", async status => {
  const { getByTitle, getByText } = await open({ ...cell, status });
  fireEvent.click(getByTitle("Cell actions"));
  expect(getByText("Disable Cell").closest("[role=menuitem]")?.getAttribute("aria-disabled")).toBe("true");
});

it.each([["title", {}], ["collapsed", collapsed]])("shows Disabled in place of the run state in the %s row", async (_row, config) => {
  const { container, state } = await open({ ...disabled, config: { ...disabled.config, ...config } });
  expect(state()).toBe("Disabled");
  expect(container.querySelector(".run-interpreter")?.textContent).toBe("spark.pyspark");
});

it("does not run a disabled cell and tells how to enable it", async () => {
  const { container, getByRole } = await open(disabled);
  const button = getByRole<HTMLButtonElement>("button", { name: "Run cell 1" });
  expect(button.disabled).toBe(true);
  expect(button.title).toBe("This cell is disabled");
  fireEvent.keyDown(container.querySelector(".pblock.selected")!, { key: "Enter", metaKey: true });
  await waitFor(() => expect(messages().map(m => m.text)).toContain("This cell is disabled. Enable it in the menu of the cell."));
  expect(callsOf("zeppelin.paragraph.run")).toEqual([]);
});

it("runs a cell only after the server saved that it is enabled", async () => {
  const { container, getByTitle, getByText } = await open(disabled);
  const save = Promise.withResolvers<null>();
  const answer = api.getMockImplementation()!;
  api.mockImplementation((method, params) => method === "zeppelin.paragraph.config" ? save.promise : answer(method, params));
  fireEvent.click(getByTitle("Cell actions"));
  fireEvent.click(getByText("Enable Cell"));
  fireEvent.keyDown(container.querySelector(".pblock.selected")!, { key: "Enter", metaKey: true });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(callsOf("zeppelin.paragraph.run")).toEqual([]);
  save.resolve(null);
  await waitFor(() => expect(callsOf("zeppelin.paragraph.run")).toHaveLength(1));
});

it.each([
  ["Run Through This Cell", "zeppelin.paragraph.run"],
  ["Run all", "zeppelin.note.runAll"],
])("starts %s only after the server saved that a cell is enabled", async (label, method) => {
  setState({ activeTab: "test:n" });
  const { getByTitle, getByText } = await open(disabled);
  const header = render(() => <>{headerActions()}</>);
  const save = Promise.withResolvers<null>();
  const answer = api.getMockImplementation()!;
  api.mockImplementation((name, params) => name === "zeppelin.paragraph.config" ? save.promise : answer(name, params));
  fireEvent.click(getByTitle("Cell actions"));
  fireEvent.click(getByText("Enable Cell"));
  if (label === "Run all") fireEvent.click(header.getByTitle(label));
  else {
    fireEvent.click(getByTitle("Cell actions"));
    fireEvent.click(getByText(label));
  }
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(callsOf(method)).toEqual([]);
  save.resolve(null);
  // waitFor needs a real setInterval.
  await vi.waitFor(() => expect(callsOf(method)).toHaveLength(1));
});

it("shows the run state of a cell that another client disables while it runs", async () => {
  const { state } = await open({ ...disabled, status: "RUNNING", dateFinished: undefined });
  expect(state()).toMatch(/^Running/);
});
