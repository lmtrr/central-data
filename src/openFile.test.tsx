// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import App from "./App";
import { setPaletteOpen } from "./components/CommandPalette";
import { setState, state } from "./store";

const open = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/plugin-dialog", () => ({ open }));
vi.mock("./sidecar", () => ({ callSidecar: async () => null }));
afterEach(() => { cleanup(); open.mockReset(); });

it.each([
  ["start screen", () => screen.findByText("Open file", { selector: ".welcome button" })],
  ["palette", () => { setPaletteOpen("search"); return screen.findByText("Open file", { selector: ".palette-item span" }); }],
])("opens a local file from the %s", async (_, button) => {
  setState({ connections: [], tabs: [], activeTab: null });
  open.mockResolvedValue("/data/orders.parquet");
  render(() => <App />);
  fireEvent.click(await button());
  await waitFor(() => expect(state.tabs).toMatchObject([{ kind: "file", title: "orders.parquet", filePath: "/data/orders.parquet" }]));
});
