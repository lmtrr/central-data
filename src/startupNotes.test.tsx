// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import App from "./App";
import { queryClient } from "./views/spark/query";
import { showSidebar } from "./sidebar";
import { state } from "./store";

const store = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), save: vi.fn() }));
const api = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/plugin-store", () => ({ Store: { load: async () => store } }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("./sidecar", () => ({ callSidecar: api }));
afterEach(() => { cleanup(); queryClient.clear(); });

it("loads the notes of a restored Zeppelin connection after the start", async () => {
  api.mockImplementation(async (m: string) => (m === "zeppelin.notes" ? [{ id: "1", path: "/first" }] : null));
  store.get.mockResolvedValue({
    connections: [{ id: "z", name: "Zep", type: "zeppelin", url: "http://z", authType: "none" }],
    settings: { treeExpanded: { z: true } }, tabs: [],
  });
  render(() => <App />);
  await waitFor(() => expect(state.connections.length).toBe(1));
  await screen.findByText("Zep", { selector: ".name" });
  await new Promise((r) => setTimeout(r, 300));
  const tree = screen.queryByText("first") !== null;
  showSidebar("notebooks");
  await new Promise((r) => setTimeout(r, 300));
  const notebooks = screen.queryByText("first") !== null;
  expect({ tree, notebooks, calls: api.mock.calls.filter(([m]) => m === "zeppelin.notes").length })
    .toEqual({ tree: true, notebooks: true, calls: 1 });
});
