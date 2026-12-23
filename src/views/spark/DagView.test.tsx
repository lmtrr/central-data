// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DagResult } from "../../spark/dag";
import DagView from "./DagView";

const draw = vi.hoisted(() => vi.fn());
vi.mock("@viz-js/viz", () => ({ instance: async () => ({ renderSVGElement: draw }) }));
const drawGraph = () => new DOMParser().parseFromString(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><g class="cluster"><title>cluster_stage_7</title></g></svg>',
  "image/svg+xml").documentElement;

beforeEach(() => { draw.mockReset().mockImplementation(drawGraph); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const graph = (stageId: number): DagResult => ({ stages: [{ stageId, skipped: false, dot: `digraph G { ${stageId}; }` }], edges: [] });
const transform = () => document.querySelector<HTMLElement>(".dag-canvas")?.style.transform;
const FITTED = "scale(0.05)";

function showGraph() {
  const [dag, setDag] = createSignal<DagResult | null>(graph(1));
  render(() => <DagView dag={dag()} loading={false} error={null} onRetry={() => setDag(graph(1))} />);
  return setDag;
}

it.each([
  { place: "the visible graph", width: 800, appZooms: 0 },
  { place: "the app when the graph is in a hidden tab", width: 0, appZooms: 1 },
])("zooms only $place with the zoom shortcut", ({ width, appZooms }) => {
  const zoomApp = vi.fn();
  window.addEventListener("keydown", zoomApp);
  try {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(width);
    render(() => <DagView dag={null} loading={false} error={null} onRetry={() => {}} />);
    fireEvent.keyDown(document.body, { key: "=", metaKey: true });
    expect(zoomApp).toHaveBeenCalledTimes(appZooms);
  } finally { window.removeEventListener("keydown", zoomApp); }
});

it("opens a stage on a click, but not at the end of a drag", async () => {
  const onStageClick = vi.fn();
  render(() => <DagView dag={{ stages: [], edges: [] }} loading={false} error={null} onRetry={() => {}} onStageClick={onStageClick} />);
  const cluster = await waitFor(() => {
    const el = document.querySelector("g.cluster");
    if (!el) throw new Error("The graph is not ready");
    return el;
  });
  // jsdom has no PointerEvent, and a plain event has no position.
  fireEvent(cluster, new MouseEvent("pointerdown", { bubbles: true, clientX: 0 }));
  fireEvent(window, new MouseEvent("pointermove", { clientX: 40 }));
  fireEvent.pointerUp(window);
  fireEvent.click(cluster);
  expect(onStageClick).not.toHaveBeenCalled();
  fireEvent(cluster, new MouseEvent("pointerdown", { bubbles: true, clientX: 40 }));
  fireEvent.pointerUp(window);
  fireEvent.click(cluster);
  expect(onStageClick).toHaveBeenCalledWith(7);
});

it("keeps the zoom after a refresh with an equal graph, and fits a different graph", async () => {
  const setDag = showGraph();
  await waitFor(() => expect(transform()).toContain(FITTED));
  fireEvent.click(document.querySelector('[title="100%"]')!);
  setDag(graph(1));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(transform()).toContain("scale(1)");
  expect(draw).toHaveBeenCalledOnce();
  setDag(graph(2));
  await waitFor(() => expect(transform()).toContain(FITTED));
});

it("shows the loading text again when the graph goes away", async () => {
  const setDag = showGraph();
  await waitFor(() => expect(transform()).toContain(FITTED));
  setDag(null);
  expect(screen.queryByText("Rendering graph…")).not.toBeNull();
});

it("removes the error of a graph that goes away", async () => {
  draw.mockImplementation(() => { throw new Error("bad graph"); });
  const setDag = showGraph();
  await screen.findByText("Error: bad graph");
  setDag(null);
  expect(screen.queryByText("Error: bad graph")).toBeNull();
  expect(screen.queryByText("Rendering graph…")).not.toBeNull();
});

it("renders an equal graph again with Retry after an error", async () => {
  draw.mockImplementationOnce(() => { throw new Error("bad graph"); });
  showGraph();
  await screen.findByText("Error: bad graph");
  fireEvent.click(screen.getByText("Retry"));
  await waitFor(() => expect(document.querySelector("g.cluster")).not.toBeNull());
  expect(screen.queryByText("Error: bad graph")).toBeNull();
});

const view = () => {
  const [, x, y, scale] = /translate\((.+)px, (.+)px\) scale\((.+)\)/.exec(transform()!)!;
  return { x: Number(x), y: Number(y), scale: Number(scale) };
};

it("moves the graph with a scroll and zooms it with a pinch", async () => {
  showGraph();
  await waitFor(() => expect(transform()).toContain(FITTED));
  fireEvent.click(document.querySelector('[title="100%"]')!);
  const viewport = document.querySelector(".dag-viewport")!;
  fireEvent.wheel(viewport, { deltaX: 30, deltaY: 12 });
  expect(view()).toEqual({ x: -30, y: -12, scale: 1 });
  fireEvent.wheel(viewport, { deltaY: -10, ctrlKey: true });
  const pinched = view().scale;
  expect(pinched).toBeGreaterThan(1);
  expect(pinched).toBeLessThan(1.2);
  // WebKit gives gesture events for a pinch, and no wheel events.
  fireEvent(viewport, new Event("gesturestart", { cancelable: true }));
  fireEvent(viewport, Object.assign(new Event("gesturechange", { cancelable: true }), { scale: 2, clientX: 0, clientY: 0 }));
  expect(view().scale).toBeCloseTo(pinched * 2);
});

it("fits the graph again after a resize, but only while the user did not change the view", async () => {
  let resize!: (width: number) => void;
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: (entries: object[]) => void) { resize = (width) => callback([{ contentRect: { width } }]); }
    observe() {}
    disconnect() {}
  });
  showGraph();
  await waitFor(() => expect(transform()).toContain(FITTED));
  const viewport = document.querySelector(".dag-viewport")!;
  vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 100));
  resize(0);
  expect(transform()).toContain(FITTED);
  resize(100);
  expect(view().scale).toBe(1);
  fireEvent.click(document.querySelector('[title^="Zoom in"]')!);
  const zoomed = view();
  resize(300);
  expect(view()).toEqual(zoomed);
  fireEvent.click(document.querySelector('[title="Fit"]')!);
  expect(view().scale).toBe(1);
  vi.unstubAllGlobals();
});
