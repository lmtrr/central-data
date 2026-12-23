// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Connection } from "../../connections/types";
import { queryClient } from "../spark/query";
import ZeppelinView from "./ZeppelinView";

const api = vi.hoisted(() => vi.fn());
vi.mock("../../sidecar", () => ({ callSidecar: api }));

const connection = { id: "z", name: "Z", type: "zeppelin", url: "http://z" } as Connection;
const CELLS = ["a", "b", "c", "d"];
const CELL_HEIGHT = 100;

// jsdom has no layout, no pointer capture and no PointerEvent.
beforeEach(() => {
  window.PointerEvent ??= class extends MouseEvent {} as unknown as typeof PointerEvent;
  HTMLElement.prototype.setPointerCapture = () => {};
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const block = this.closest(".pblock");
    const index = [...document.querySelectorAll(".pblock")].indexOf(block!);
    return index < 0 ? new DOMRect(0, 0, 800, CELLS.length * CELL_HEIGHT) : new DOMRect(0, index * CELL_HEIGHT, 800, CELL_HEIGHT);
  });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  localStorage.clear();
  api.mockReset();
  vi.restoreAllMocks();
});

async function openNote() {
  api.mockImplementation(async (method: string) =>
    (method === "zeppelin.note.get" ? { id: "n", name: "Test", paragraphs: CELLS.map(id => ({ id, text: id })) } : null));
  const { container } = render(() => <ZeppelinView conn={connection} noteId="n" tabKey="test:n" />);
  await waitFor(() => expect(container.querySelectorAll(".cell-grip")).toHaveLength(CELLS.length));
  return { grips: container.querySelectorAll<HTMLElement>(".cell-grip"), blocks: container.querySelectorAll<HTMLElement>(".pblock") };
}

const moves = () => api.mock.calls.filter(([method]) => method === "zeppelin.paragraph.move").map(([, p]) => [p.paragraphId, p.index]);

// The native file drop of the app takes the dragover and drop events, so a drag gets only pointer events.
it("moves a cell with pointer events, and shows the place before the release", async () => {
  const { grips, blocks } = await openNote();
  fireEvent.pointerDown(grips[0], { button: 0, clientX: 700, clientY: 10 });
  fireEvent.pointerMove(grips[0], { clientX: 700, clientY: 2 * CELL_HEIGHT + 80 });
  expect(blocks[3].classList.contains("drop-before")).toBe(true);
  expect(moves()).toEqual([]);
  fireEvent.pointerUp(grips[0], { clientX: 700, clientY: 2 * CELL_HEIGHT + 80 });
  expect(moves()).toEqual([["a", 2]]);
});

function drag(grip: HTMLElement, clientY: number) {
  fireEvent.pointerDown(grip, { button: 0, clientX: 700, clientY: 10 });
  fireEvent.pointerMove(grip, { clientX: 700, clientY });
}

function drop(grip: HTMLElement, clientY: number) {
  drag(grip, clientY);
  fireEvent.pointerUp(grip, { clientX: 700, clientY });
}

// A spy on the element would change the spy of the prototype, and so all elements.
function place(element: HTMLElement, rect: () => DOMRect) {
  element.getBoundingClientRect = rect;
}

const marks = () => document.querySelectorAll(".drop-before, .drop-after").length;

it("moves a cell before a drop target using its final index", async () => {
  const { grips } = await openNote();
  drop(grips[0], 2 * CELL_HEIGHT + 10);
  expect(moves()).toEqual([["a", 1]]);
});

it.each(["Escape", "pointercancel", "lostpointercapture"])("does not move a cell after %s", async reason => {
  const { grips } = await openNote();
  const otherEscape = vi.fn();
  document.body.addEventListener("keydown", otherEscape);
  drag(grips[0], 2 * CELL_HEIGHT + 80);
  expect(marks()).toBeGreaterThan(0);
  if (reason === "Escape") fireEvent.keyDown(document.body, { key: "Escape" });
  else fireEvent(grips[0], new Event(reason, { bubbles: true }));
  document.body.removeEventListener("keydown", otherEscape);
  expect(marks()).toBe(0);
  fireEvent.pointerMove(grips[0], { clientX: 700, clientY: 2 * CELL_HEIGHT + 80 });
  fireEvent.pointerUp(grips[0], { clientX: 700, clientY: 2 * CELL_HEIGHT + 80 });
  expect(otherEscape).not.toHaveBeenCalled();
  expect(marks()).toBe(0);
  expect(moves()).toEqual([]);
});

it("does not move a cell after a press without a move", async () => {
  const { grips } = await openNote();
  // The pointer is above another cell, so only the threshold stops the move.
  fireEvent.pointerDown(grips[0], { button: 0, clientX: 700, clientY: 2 * CELL_HEIGHT + 80 });
  fireEvent.pointerMove(grips[0], { clientX: 701, clientY: 2 * CELL_HEIGHT + 81 });
  fireEvent.pointerUp(grips[0], { clientX: 701, clientY: 2 * CELL_HEIGHT + 81 });
  expect(moves()).toEqual([]);
});

it("shows no mark and sends no request when the cell stays at its place", async () => {
  const { grips } = await openNote();
  drag(grips[1], 2 * CELL_HEIGHT + 10);
  expect(marks()).toBe(0);
  fireEvent.pointerUp(grips[1], { clientX: 700, clientY: 2 * CELL_HEIGHT + 10 });
  expect(moves()).toEqual([]);
});

it.each([["in a gap", 2 * CELL_HEIGHT - 5, 1], ["below the last cell", CELLS.length * CELL_HEIGHT + 90, 3]])(
  "uses the nearest place %s", async (_place, clientY, index) => {
  const GAP = 20;
  const { grips, blocks } = await openNote();
  blocks.forEach((block, i) => place(block, () => new DOMRect(0, i * CELL_HEIGHT, 800, CELL_HEIGHT - GAP)));
  drop(grips[0], clientY);
  expect(moves()).toEqual([["a", index]]);
});

it("moves a cell below a collapsed cell", async () => {
  api.mockImplementation(async (method: string) => (method === "zeppelin.note.get" ? { id: "n", name: "Test", paragraphs: [
    { id: "a", text: "a" }, { id: "b", text: "b", config: { editorHide: true, tableHide: true } }, { id: "c", text: "c" },
  ] } : null));
  const { container } = render(() => <ZeppelinView conn={connection} noteId="n" tabKey="test:n" />);
  await waitFor(() => expect(container.querySelector(".pcollapsed-row")).toBeTruthy());
  const cells = container.querySelectorAll<HTMLElement>(".pblock, .pcollapsed-row");
  cells.forEach((cell, i) => place(cell, () => new DOMRect(0, i * CELL_HEIGHT, 800, CELL_HEIGHT)));
  const grip = container.querySelector<HTMLElement>(".cell-grip")!;
  drag(grip, CELL_HEIGHT + 80);
  expect(cells[2].classList.contains("drop-before")).toBe(true);
  fireEvent.pointerUp(grip, { clientX: 700, clientY: CELL_HEIGHT + 80 });
  expect(moves()).toEqual([["a", 1]]);
});

it("scrolls near the bottom edge and updates the place until the drag ends", async () => {
  const VIEW_HEIGHT = 2 * CELL_HEIGHT;
  const frames = new Map<number, FrameRequestCallback>();
  let lastFrame = 0;
  const { grips, blocks } = await openNote();
  vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => { frames.set(++lastFrame, callback); return lastFrame; });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(id => { frames.delete(id); });
  const scroller = document.querySelector<HTMLElement>(".pg-scroll")!;
  place(scroller, () => new DOMRect(0, 0, 800, VIEW_HEIGHT));
  blocks.forEach((block, i) => place(block, () => new DOMRect(0, i * CELL_HEIGHT - scroller.scrollTop, 800, CELL_HEIGHT)));
  const runFrames = () => {
    const callbacks = [...frames.values()];
    frames.clear();
    callbacks.forEach(callback => callback(0));
  };

  drag(grips[0], VIEW_HEIGHT - 10);
  expect(blocks[2].classList.contains("drop-before")).toBe(true);
  while (scroller.scrollTop < CELL_HEIGHT) {
    const before = scroller.scrollTop;
    runFrames();
    expect(scroller.scrollTop).toBeGreaterThan(before);
  }
  expect(blocks[3].classList.contains("drop-before")).toBe(true);
  fireEvent.pointerUp(grips[0], { clientX: 700, clientY: VIEW_HEIGHT - 10 });
  expect(frames.size).toBe(0);
  expect(moves()).toEqual([["a", 2]]);
});

it("captures the pointer, because an HTML output below it is a different document", async () => {
  const { grips } = await openNote();
  const capture = vi.fn();
  grips[0].setPointerCapture = capture;
  const press = new MouseEvent("pointerdown", { bubbles: true, button: 0 });
  fireEvent(grips[0], Object.assign(press, { pointerId: 7 }));
  expect(capture).toHaveBeenCalledWith(7);
});

it("does not move a cell after a release beside the note", async () => {
  const { grips } = await openNote();
  drag(grips[0], 2 * CELL_HEIGHT + 80);
  fireEvent.pointerMove(grips[0], { clientX: -50, clientY: 2 * CELL_HEIGHT + 80 });
  expect(marks()).toBe(0);
  fireEvent.pointerUp(grips[0], { clientX: -50, clientY: 2 * CELL_HEIGHT + 80 });
  expect(moves()).toEqual([]);
});

it("does not start a drag with Control, because it opens the menu", async () => {
  const { grips } = await openNote();
  fireEvent.pointerDown(grips[0], { button: 0, ctrlKey: true, clientX: 700, clientY: 10 });
  fireEvent.pointerMove(grips[0], { clientX: 700, clientY: 2 * CELL_HEIGHT + 80 });
  expect(marks()).toBe(0);
});

it("keeps the mark after the last cell when the selection changes", async () => {
  const { grips, blocks } = await openNote();
  drag(grips[0], CELLS.length * CELL_HEIGHT - 10);
  expect(blocks[3].classList.contains("drop-after")).toBe(true);
  fireEvent.click(blocks[3]);
  expect(blocks[3].classList.contains("selected")).toBe(true);
  expect(blocks[3].classList.contains("drop-after")).toBe(true);
});
