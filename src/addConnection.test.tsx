// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import App from "./App";
import { OPEN_CONNECTION_MENU_EVENT, requestAddConnection } from "./addConnection";
import { setPaletteOpen } from "./components/CommandPalette";
import { setState, showSidebar, sidebarMode, state } from "./store";

vi.mock("./sidecar", () => ({ callSidecar: async () => null }));
afterEach(cleanup);

it.each([
  ["the sidebar is hidden", () => setState("sidebarVisible", false)],
  ["the sidebar shows notebooks", () => { if (sidebarMode() !== "notebooks") showSidebar("notebooks"); }],
  ["the sidebar shows databases", () => { if (sidebarMode() !== "databases") showSidebar("databases"); }],
])("opens the add menu from the palette when %s", async (_, arrange) => {
  setState({ connections: [], tabs: [], activeTab: null, sidebarVisible: true });
  arrange();
  render(() => <App />);
  setPaletteOpen(true);
  fireEvent.click(await screen.findByText("Add connection", { selector: ".palette-item span" }));
  const search = await screen.findByLabelText("Search services");
  expect(search.getAttribute("placeholder")).toBe("Search services");
  expect(state.sidebarVisible).toBe(true);
  expect(sidebarMode()).toBe("connections");
});

it.each([undefined, "kafka"])("sends the menu id %s with the request", async (menuId) => {
  setState("sidebarVisible", true);
  const request = new Promise<Event>((resolve) => window.addEventListener(OPEN_CONNECTION_MENU_EVENT, resolve, { once: true }));
  requestAddConnection(menuId);
  // A CustomEvent changes undefined to null.
  expect((await request as CustomEvent).detail ?? undefined).toBe(menuId);
});
