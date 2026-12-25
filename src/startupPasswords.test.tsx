// @vitest-environment jsdom
import { cleanup, render, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import App from "./App";

const invoke = vi.hoisted(() => vi.fn(async (_command: string, _args?: unknown): Promise<unknown> => null));
const get = async () => ({ connections: [], settings: { passwordsToDelete: ["old"] } });
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/plugin-store", () => ({ Store: { load: async () => ({ get, set: async () => {}, save: async () => {} }) } }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ isFullscreen: async () => false, onResized: async () => () => {}, onCloseRequested: async () => () => {} }),
}));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("./sidecar", () => ({ callSidecar: async () => null }));
afterEach(cleanup);

it("deletes the passwords that an earlier removal left in the keychain", async () => {
  render(() => <App />);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("secret_delete", { connectionId: "old" }));
});
