// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import SidebarPanel from "../app/SidebarPanel";
import { setState, state } from "../store";
import SplitPane from "./SplitPane";

vi.mock("./ToolWindow", () => ({ default: () => <p>Connections</p> }));
vi.mock("./DatabaseWindow", () => ({ default: () => <p>Databases</p> }));

const POINTER_ID = 7;
const RAIL_WIDTH = 44;
const capture = vi.fn();

// jsdom has no layout, no pointer capture and no PointerEvent.
beforeEach(() => {
  capture.mockClear();
  HTMLElement.prototype.setPointerCapture = capture;
  vi.stubGlobal("PointerEvent", class extends MouseEvent {
    pointerId = POINTER_ID;
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1000, 1000));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const views = [
  ["the sidebar", () => <SidebarPanel />, () => state.toolWindowWidth + RAIL_WIDTH],
  ["the panes", () => <SplitPane direction="horizontal" first="a" second="b" />,
    () => Number(screen.getByRole("separator").getAttribute("aria-valuenow")) * 10],
] as const;

it.each(views)("resizes %s with the captured pointer, so an HTML output does not take its events", (_name, view, position) => {
  setState({ sidebarVisible: true, toolWindowWidth: 280 });
  const { container } = render(view);
  const splitter = container.querySelector(".splitter")!;
  fireEvent.pointerDown(splitter, { button: 0, clientX: 300 });
  expect(capture).toHaveBeenCalledWith(POINTER_ID);
  fireEvent.pointerMove(splitter, { clientX: 400 });
  expect(position()).toBe(400);
  fireEvent(splitter, new Event("lostpointercapture"));
  fireEvent.pointerMove(splitter, { clientX: 450 });
  expect(position()).toBe(400);
});

it.each(views)("does not resize %s with the right button", (_name, view, position) => {
  setState({ sidebarVisible: true, toolWindowWidth: 280 });
  const { container } = render(view);
  const splitter = container.querySelector(".splitter")!;
  const before = position();
  fireEvent.pointerDown(splitter, { button: 2, clientX: 300 });
  fireEvent.pointerMove(splitter, { clientX: 400 });
  expect(position()).toBe(before);
});
