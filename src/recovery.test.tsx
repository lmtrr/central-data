// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "./App";
import { flushState, setSetting } from "./store";

const store = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), save: vi.fn() }));
vi.mock("@tauri-apps/plugin-store", () => ({ Store: { load: async () => store } }));
vi.mock("./sidecar", () => ({ callSidecar: async () => null }));

const damaged = { schemaVersion: 999, connections: [{ id: "a", name: "Prod" }] };
beforeEach(() => { vi.clearAllMocks(); store.get.mockResolvedValue(damaged); });
afterEach(cleanup);

it("keeps a backup of unreadable settings before it starts with new settings", async () => {
  render(() => <App />);
  fireEvent.click(await screen.findByText("Start with new settings"));
  await waitFor(() => expect(store.save).toHaveBeenCalled());
  expect(store.set).toHaveBeenCalledWith(expect.stringMatching(/^backup:/), damaged);
  setSetting("theme", "light");
  await flushState();
  expect(store.set).toHaveBeenLastCalledWith("state", expect.objectContaining({ settings: expect.objectContaining({ theme: "light" }) }));
});

it("does not write anything when the user keeps the unreadable settings", async () => {
  render(() => <App />);
  await screen.findByText("Start with new settings");
  fireEvent.click(screen.getByText("Cancel"));
  setSetting("theme", "dark");
  await flushState();
  expect(store.set).not.toHaveBeenCalled();
});

it("does not report damaged settings when only the start screen cannot show a connection", async () => {
  store.get.mockResolvedValue({ connections: [{ id: "h", name: "Hive", type: "hive", authType: "none", hive: { uri: 5 } }], tabs: [] });
  render(() => <App />);
  await screen.findByText('"Home" cannot be shown');
  expect(screen.queryByText("Start with new settings")).toBeNull();
});
