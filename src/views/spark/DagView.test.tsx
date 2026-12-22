// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import DagView from "./DagView";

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
