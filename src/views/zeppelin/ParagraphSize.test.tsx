// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { cleanup, fireEvent, render, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { headerActions } from "../../breadcrumb";
import type { Connection } from "../../connections/types";
import { requestRefresh } from "../../refresh";
import { dispatchSidecarNotification } from "../../sidecarEvents";
import { messages } from "../../status";
import { setState } from "../../store";
import { queryClient } from "../spark/query";
import ZeppelinView from "./ZeppelinView";

const api = vi.hoisted(() => vi.fn());
vi.mock("../../sidecar", () => ({ callSidecar: api }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

const connection = { id: "local", name: "Test", type: "zeppelin", url: "http://localhost" } as Connection;
const CELL_WIDTH = 600;
const OUTPUT_HEIGHT = 200;
const WIDTH = "Width of cell 1";
const HEIGHT = "Height of output 1";

// jsdom has no layout, no pointer capture and no PointerEvent.
beforeEach(() => {
  window.PointerEvent ??= class extends MouseEvent {} as unknown as typeof PointerEvent;
  HTMLElement.prototype.setPointerCapture = () => {};
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, CELL_WIDTH, OUTPUT_HEIGHT));
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  localStorage.clear();
  api.mockReset();
  vi.restoreAllMocks();
});

const graph = { mode: "table", height: 300, optionOpen: false };
const config = { colWidth: 6, enabled: true, custom: { kept: 1 }, results: { "0": { graph, helium: { kept: 2 } } } };
const cell = { id: "a", text: "a", status: "FINISHED", config, results: { code: "SUCCESS", msg: [{ type: "TEXT", data: "output" }] } };

type Save = { config: Record<string, unknown>; done: PromiseWithResolvers<null> };

async function openNote(change: object = {}, others: object[] = [{ id: "b", text: "b" }]) {
  const saves: Save[] = [];
  api.mockImplementation(async (method, params) => {
    if (method === "zeppelin.note.get") return { id: "n", name: "Test", paragraphs: [{ ...cell, ...change }, ...others] };
    if (method === "zeppelin.live.open") return { sessionId: "size" };
    if (method !== "zeppelin.paragraph.config") return null;
    const done = Promise.withResolvers<null>();
    saves.push({ config: params.config, done });
    return done.promise;
  });
  const ui = render(() => <ZeppelinView conn={connection} noteId="n" tabKey="test:n" />);
  await ui.findByLabelText(WIDTH);
  await waitFor(() => expect(api.mock.calls.some(([method]) => method === "zeppelin.live.open")).toBe(true));
  await settle();
  const cells = () => [...ui.container.querySelectorAll<HTMLElement>(".pcell")];
  const box = () => ui.container.querySelector<HTMLElement>(".output-box")!;
  return { ...ui, saves, cells, box };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const live = (paragraph: object) => dispatchSidecarNotification({ method: "zeppelin.live.event", params: {
  sessionId: "size", op: "PARAGRAPH", data: { paragraph },
} });

function drag(handle: HTMLElement, x: number, y: number) {
  fireEvent.pointerDown(handle, { button: 0, clientX: 600, clientY: 200 });
  fireEvent.pointerMove(handle, { clientX: 600 + x, clientY: 200 + y });
}

it("puts a cell with six columns on half of the row", async () => {
  const { cells } = await openNote();
  expect(cells().map(el => el.style.width)).toEqual(["50%", "100%"]);
});

it("snaps the width during a drag and saves it one time with all other fields", async () => {
  const { getByLabelText, cells, saves } = await openNote();
  const handle = getByLabelText(WIDTH);
  drag(handle, 210, 0);
  expect(cells()[0].style.width).toBe("66.66666666666666%");
  expect(handle.getAttribute("aria-valuenow")).toBe("8");
  expect(saves).toHaveLength(0);
  fireEvent.pointerUp(handle);
  expect(saves.map(save => save.config)).toEqual([{ ...config, colWidth: 8 }]);
  const methods = api.mock.calls.map(([method]) => method);
  expect(methods).not.toContain("zeppelin.paragraph.update");
  expect(methods).not.toContain("zeppelin.paragraph.run");
  expect(Object.keys(localStorage).filter(key => key.includes("draft"))).toEqual([]);
});

it("holds the new width when old copies arrive during the drag and the save", async () => {
  const { getByLabelText, cells, saves } = await openNote();
  const handle = getByLabelText(WIDTH);
  drag(handle, -300, 0);
  live({ ...cell, config: { ...config, custom: "newer" } });
  expect(cells()[0].style.width).toBe("25%");
  fireEvent.pointerUp(handle);
  expect(saves[0].config).toMatchObject({ colWidth: 3, custom: "newer" });
  live({ ...cell, status: "RUNNING" });
  expect(cells()[0].style.width).toBe("25%");
  saves[0].done.resolve(null);
  await settle();
  expect(cells()[0].style.width).toBe("25%");
});

it("returns to the old width and reports the error when the save fails", async () => {
  const { getByLabelText, cells, saves } = await openNote();
  const handle = getByLabelText(WIDTH);
  drag(handle, 300, 0);
  fireEvent.pointerUp(handle);
  expect(cells()[0].style.width).toBe("75%");
  saves[0].done.reject(new Error("no write access"));
  await waitFor(() => expect(cells()[0].style.width).toBe("50%"));
  expect(messages().some(m => m.text.includes("no write access"))).toBe(true);
});

it.each(["Escape", "pointercancel"])("restores the old width after %s", async reason => {
  const { getByLabelText, cells, saves } = await openNote();
  const handle = getByLabelText(WIDTH);
  drag(handle, 300, 0);
  expect(cells()[0].style.width).toBe("75%");
  if (reason === "Escape") fireEvent.keyDown(document.body, { key: "Escape" });
  else fireEvent.pointerCancel(handle);
  expect(cells()[0].style.width).toBe("50%");
  fireEvent.pointerUp(handle);
  expect(saves).toHaveLength(0);
});

it("sends one request for several quick arrow keys", async () => {
  const { getByLabelText, cells, saves } = await openNote();
  const handle = getByLabelText(WIDTH);
  for (let i = 0; i < 3; i++) fireEvent.keyDown(handle, { key: "ArrowRight" });
  expect(cells()[0].style.width).toBe("75%");
  expect(saves).toHaveLength(0);
  await waitFor(() => expect(saves.map(save => save.config.colWidth)).toEqual([9]));
});

it("sets the width from the cell menu", async () => {
  const { container, getByText, saves } = await openNote();
  fireEvent.click(container.querySelector(".para-menu-btn")!);
  fireEvent.click(getByText("Width"));
  expect(getByText("1/2").closest(".item")?.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(getByText("1/3"));
  expect(saves.map(save => save.config.colWidth)).toEqual([4]);
});

it("sends the next change of the same cell only after the first save ends", async () => {
  const { getByLabelText, getAllByTitle, saves } = await openNote();
  const handle = getByLabelText(WIDTH);
  drag(handle, 300, 0);
  fireEvent.pointerUp(handle);
  fireEvent.click(getAllByTitle("Collapse")[0]);
  expect(saves).toHaveLength(1);
  saves[0].done.resolve(null);
  await waitFor(() => expect(saves).toHaveLength(2));
  expect(saves[1].config).toMatchObject({ colWidth: 9, editorHide: true, tableHide: true });
});

it.each([
  ["TEXT", { graph, textHeight: 450 }],
  ["TABLE", { graph: { ...graph, height: 450 } }],
])("sets the height of a %s output, keeps the other fields and keeps it after a new run", async (type, savedOutput) => {
  const results = { code: "SUCCESS", msg: [{ type, data: "output" }] };
  const { getByLabelText, box, saves } = await openNote({ results });
  expect(box().style.height).toBe("");
  const handle = getByLabelText(HEIGHT);
  drag(handle, 0, 150);
  expect(box().style.height).toBe("350px");
  live({ ...cell, results: { msg: [{ type, data: "more output" }] } });
  fireEvent.pointerMove(handle, { clientX: 600, clientY: 450 });
  fireEvent.pointerUp(handle);
  const saved = { ...config, results: { "0": { ...savedOutput, helium: { kept: 2 } } } };
  expect(saves.map(save => save.config)).toEqual([saved]);
  saves[0].done.resolve(null);
  await settle();
  live({ ...cell, config: saved, status: "RUNNING", results: null });
  live({ ...cell, config: saved, results });
  expect(box().style.height).toBe("450px");
});

it("returns to the automatic height on a double click", async () => {
  const { getByLabelText, box, saves } = await openNote({
    config: { ...config, results: [{ graph, textHeight: 500 }] },
  });
  expect(box().style.height).toBe("500px");
  fireEvent.dblClick(getByLabelText(HEIGHT));
  expect(box().style.height).toBe("");
  expect(saves[0].config.results).toEqual([{ graph, textHeight: 300 }]);
});

it("ignores the height that the Zeppelin page wrote for a text output", async () => {
  const { box } = await openNote({ config: { ...config, results: [{ graph: { ...graph, height: 500 } }] } });
  expect(box().style.height).toBe("");
});

it("does not save a height when the pointer goes down and up at one place", async () => {
  const { getByLabelText, saves } = await openNote();
  const handle = getByLabelText(HEIGHT);
  drag(handle, 0, 1);
  expect(handle.classList.contains("dragging")).toBe(true);
  fireEvent.pointerUp(handle);
  expect(saves).toHaveLength(0);
});

it.each([[100, 0], [500, 1]])("drops a cell beside a narrow cell by the horizontal half (x %i)", async (clientX, index) => {
  const { container } = await openNote({}, [{ id: "b", text: "b" }, { id: "c", text: "c" }]);
  const grip = container.querySelectorAll<HTMLElement>(".cell-grip")[2];
  const cells = container.querySelectorAll(".pblock");
  fireEvent.pointerDown(grip, { button: 0, clientX: 300, clientY: 150 });
  fireEvent.pointerMove(grip, { clientX, clientY: 10 });
  expect(cells[index].classList.contains("drop-before")).toBe(true);
});

it.each([["drag", 5010], ["key", 5020]])("changes an output above the height limit from its real height with a %s", async (way, height) => {
  const { getByLabelText, box } = await openNote();
  vi.spyOn(box(), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, CELL_WIDTH, 5020));
  const handle = getByLabelText(HEIGHT);
  if (way === "drag") drag(handle, 0, -10);
  else fireEvent.keyDown(handle, { key: "ArrowDown" });
  expect(box().style.height).toBe(`${height}px`);
});

it("collapses all cells in one step, sends one request for each and opens a cell again when its save fails", async () => {
  const COUNT = 30;
  let configReads = 0;
  const paragraphs = Array.from({ length: COUNT }, (_, i) => ({
    id: `p${i}`, text: "", get config() { configReads++; return { colWidth: 12 }; },
  }));
  const saves = new Map<string, PromiseWithResolvers<null>>();
  const requests: string[] = [];
  api.mockImplementation(async (method, params) => {
    if (method === "zeppelin.note.get") return { id: "n", name: "Test", paragraphs };
    if (method === "zeppelin.live.open") return { sessionId: "size" };
    if (method !== "zeppelin.paragraph.config") return null;
    expect(params.config).toEqual({ colWidth: 12, editorHide: true, tableHide: true });
    requests.push(params.paragraphId);
    const done = Promise.withResolvers<null>();
    saves.set(params.paragraphId, done);
    return done.promise;
  });
  setState({ activeTab: "test:n" });
  const { container, getByTitle, getByText } = render(() => <>
    <ZeppelinView conn={connection} noteId="n" tabKey="test:n" />{headerActions()}
  </>);
  await waitFor(() => expect(container.querySelectorAll(".pblock")).toHaveLength(COUNT));
  await settle();
  const collapsed = () => container.querySelectorAll(".pg-collapsed").length;
  fireEvent.click(getByTitle("More"));
  configReads = 0;
  fireEvent.click(getByText("Collapse All"));
  expect(collapsed()).toBe(COUNT);
  expect(requests).toEqual(paragraphs.map(p => p.id));
  saves.get("p1")!.reject(new Error("collapse refused"));
  for (const save of saves.values()) save.resolve(null);
  await waitFor(() => expect(collapsed()).toBe(COUNT - 1));
  await settle();
  expect(collapsed()).toBe(COUNT - 1);
  expect(container.querySelectorAll(".pcell")[1].querySelector(".pg-collapsed")).toBeNull();
  expect(messages().some(m => m.text.includes("collapse refused"))).toBe(true);
  // A few reads for each cell. A read of all cells for each change makes a large note stop.
  expect(configReads).toBeLessThan(COUNT * 10);
});

it("reads the note again when a config save made a reload old", async () => {
  // The view must start its sync timer with these timers.
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const { getByLabelText, container, cells, saves } = await openNote();
    const reads: PromiseWithResolvers<unknown>[] = [];
    const previous = api.getMockImplementation()!;
    api.mockImplementation(async (method, params) => {
      if (method === "zeppelin.live.open") return null;
      if (method !== "zeppelin.note.get") return previous(method, params);
      const read = Promise.withResolvers<unknown>();
      reads.push(read);
      return read.promise;
    });
    dispatchSidecarNotification({ method: "zeppelin.live.event", params: { sessionId: "size", op: "SESSION_LOGOUT", data: {} } });
    const note = (colWidth: number) => ({ id: "n", name: "Test", paragraphs: [{ ...cell, config: { ...config, colWidth } }] });

    requestRefresh("test:n");
    for (const attempt of [0, 1]) {
      // The query waits one second before it tries again.
      await vi.waitFor(() => expect(reads).toHaveLength(attempt + 1), { timeout: 5000 });
      reads[attempt].reject(new Error("offline"));
    }
    await waitFor(() => expect(container.querySelector(".error-banner")?.textContent).toContain("offline"));
    fireEvent.click(container.querySelector(".error-banner button")!);
    await vi.advanceTimersByTimeAsync(10);
    expect(reads).toHaveLength(3);
    const handle = getByLabelText(WIDTH);
    drag(handle, 300, 0);
    fireEvent.pointerUp(handle);
    saves[0].done.resolve(null);
    await vi.advanceTimersByTimeAsync(10);
    reads[2].resolve(note(6));
    await vi.advanceTimersByTimeAsync(10);
    expect(cells()[0].style.width).toBe("75%");

    await vi.advanceTimersByTimeAsync(3500);
    expect(reads).toHaveLength(4);
    reads[3].resolve(note(3));
    await vi.advanceTimersByTimeAsync(10);
    expect(cells()[0].style.width).toBe("25%");
    expect(container.querySelector(".error-banner")).toBeNull();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reads).toHaveLength(4);
  } finally { vi.useRealTimers(); }
});
