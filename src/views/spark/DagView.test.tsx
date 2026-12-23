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
