// @vitest-environment jsdom
import { cleanup, render, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import App from "./App";
import { saveState, setState } from "./store";
import { dialogRequest, resolveDialog } from "./dialogs";

type Close = (event: { preventDefault(): void }) => Promise<void>;
const store = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), save: vi.fn() }));
vi.mock("@tauri-apps/plugin-store", () => ({ Store: { load: async () => store } }));

const listeners = vi.hoisted(() => ({
  resize: vi.fn(), drop: vi.fn(), feedback: vi.fn(), close: vi.fn(),
}));
const hooks = vi.hoisted(() => ({
  close: vi.fn(async (_handler: Close) => listeners.close),
  resize: vi.fn(async () => listeners.resize),
  drop: vi.fn(async () => listeners.drop),
  feedback: vi.fn(async () => listeners.feedback),
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ isFullscreen: async () => false, onResized: hooks.resize, onCloseRequested: hooks.close }),
}));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ onDragDropEvent: hooks.drop }) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: hooks.feedback }));
vi.mock("./sidecar", () => ({ callSidecar: async () => null }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it("waits for the latest settings before closing even if the first write is slow", async () => {
  render(() => <App />);
  await vi.dynamicImportSettled();
  expect(hooks.close).toHaveBeenCalledOnce();
  const slow = Promise.withResolvers<void>();
  store.save.mockReturnValueOnce(slow.promise);
  const close = hooks.close.mock.calls[0][0];
  const drafts = vi.fn();
  window.addEventListener("central-data:flush-drafts", drafts, { once: true });
  saveState();
  const finished = vi.fn();
  const pending = close({ preventDefault: vi.fn() }).then(finished);
  expect(drafts).toHaveBeenCalledOnce();
  await waitFor(() => expect(store.save).toHaveBeenCalledOnce());
  setState("toolWindowWidth", 321);
  saveState();
  expect(finished).not.toHaveBeenCalled();
  slow.resolve();
  await pending;
  expect(store.set).toHaveBeenLastCalledWith("state", expect.objectContaining({ toolWindowWidth: 321 }));
  expect(store.save).toHaveBeenCalledTimes(2);
});

it("lets the user cancel close and retry a failed settings write", async () => {
  render(() => <App />);
  await vi.dynamicImportSettled();
  expect(hooks.close).toHaveBeenCalledOnce();
  const close = hooks.close.mock.calls[0][0];
  const event = { preventDefault: vi.fn() };
  store.save.mockRejectedValueOnce(new Error("Disk full"));
  saveState();
  const pending = close(event);
  await waitFor(() => expect(store.save).toHaveBeenCalledOnce());
  resolveDialog(null);
  await pending;
  expect(event.preventDefault).toHaveBeenCalledOnce();
  await close(event);
  expect(store.save).toHaveBeenCalledTimes(2);
  expect(event.preventDefault).toHaveBeenCalledOnce();
});

it("allows window close to be cancelled when a notebook cannot persist a draft", async () => {
  render(() => <App />);
  await vi.dynamicImportSettled();
  window.addEventListener("central-data:flush-drafts", event => event.preventDefault(), { once: true });
  const event = { preventDefault: vi.fn() };
  const pending = hooks.close.mock.calls[0][0](event);
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(dialogRequest()?.title).toContain("draft");
  resolveDialog(null);
  await pending;
  expect(event.preventDefault).toHaveBeenCalledOnce();
});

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
