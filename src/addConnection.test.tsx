// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import App from "./App";
import { setPaletteOpen } from "./components/CommandPalette";
import { setState, showSidebar, sidebarMode, state } from "./store";

vi.mock("./sidecar", () => ({ callSidecar: async () => null }));
afterEach(cleanup);

it.each([
  ["the sidebar is hidden", () => setState("sidebarVisible", false)],
  ["the sidebar shows databases", () => { if (sidebarMode() !== "databases") showSidebar("databases"); }],
])("opens the add menu from the palette when %s", async (_, arrange) => {
  setState({ connections: [], tabs: [], activeTab: null, sidebarVisible: true });
  arrange();
  render(() => <App />);
  setPaletteOpen("new");
  fireEvent.click(await screen.findByText("Add connection", { selector: ".palette-item span" }));
  expect(await screen.findByPlaceholderText("Add connection")).toBeTruthy();
  expect(state.sidebarVisible).toBe(true);
});
