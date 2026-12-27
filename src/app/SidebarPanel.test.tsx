// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_TOOL_WINDOW_WIDTH } from "../savedState";
import { setState, state } from "../store";
import SidebarPanel from "./SidebarPanel";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

afterEach(cleanup);

const splitter = () => screen.getByRole("separator", { name: "Resize the sidebar" });

it("changes the width of the sidebar with the arrow keys, in the limits of the pointer", () => {
  setState({ sidebarVisible: true, toolWindowWidth: 470 });
  render(() => <SidebarPanel />);
  fireEvent.keyDown(splitter(), { key: "ArrowLeft" });
  expect(state.toolWindowWidth).toBe(450);
  for (let press = 0; press < 3; press++) fireEvent.keyDown(splitter(), { key: "ArrowRight" });
  expect(state.toolWindowWidth).toBe(480);
  expect(splitter().getAttribute("aria-valuenow")).toBe("480");
});

it("goes back to the default width with a double-click on the splitter", () => {
  setState({ sidebarVisible: true, toolWindowWidth: 470 });
  render(() => <SidebarPanel />);
  fireEvent.dblClick(splitter());
  expect(state.toolWindowWidth).toBe(DEFAULT_TOOL_WINDOW_WIDTH);
});
