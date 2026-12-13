// @vitest-environment jsdom
import { cleanup, render, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import App from "./App";

const listeners = vi.hoisted(() => ({
  resize: vi.fn(), drop: vi.fn(), feedback: vi.fn(),
}));
const hooks = vi.hoisted(() => ({
  resize: vi.fn(async () => listeners.resize),
  drop: vi.fn(async () => listeners.drop),
  feedback: vi.fn(async () => listeners.feedback),
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ isFullscreen: async () => false, onResized: hooks.resize }),
}));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ onDragDropEvent: hooks.drop }) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: hooks.feedback }));
vi.mock("./sidecar", () => ({ callSidecar: async () => null }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it("removes native listeners when the app unmounts", async () => {
  const app = render(() => <App />);
  await waitFor(() => {
    for (const hook of Object.values(hooks)) expect(hook).toHaveBeenCalledOnce();
  });
  app.unmount();
  await waitFor(() => {
    for (const off of Object.values(listeners)) expect(off).toHaveBeenCalledOnce();
  });
});

it("removes a listener that finishes registration after unmount", async () => {
  const registration = Promise.withResolvers<typeof listeners.resize>();
  hooks.resize.mockReturnValueOnce(registration.promise);
  const app = render(() => <App />);
  await waitFor(() => expect(hooks.resize).toHaveBeenCalledOnce());
  app.unmount();
  registration.resolve(listeners.resize);
  await waitFor(() => expect(listeners.resize).toHaveBeenCalledOnce());
});
