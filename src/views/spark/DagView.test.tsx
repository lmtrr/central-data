// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import DagView from "./DagView";

vi.mock("@viz-js/viz", () => ({
  instance: async () => ({
    renderSVGElement: () => new DOMParser().parseFromString(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><g class="cluster"><title>cluster_stage_7</title></g></svg>',
      "image/svg+xml").documentElement,
  }),
}));

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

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
