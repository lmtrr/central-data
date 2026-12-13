import { expect, it, vi } from "vitest";
import { loadState, saveState, state } from "./store";

const load = vi.hoisted(() => vi.fn());
const get = vi.fn();
const set = vi.fn();
vi.mock("@tauri-apps/plugin-store", () => ({ Store: { load } }));

it("retries the store after an initial load failure", async () => {
  load.mockRejectedValueOnce(new Error("not ready")).mockResolvedValue({ get, set, save: vi.fn() });
  get.mockResolvedValue({ tabs: [{ key: "settings", kind: "settings", title: "Settings" }], activeTab: "settings" });
  await loadState();
  await loadState();
  expect(state.activeTab).toBe("settings");
});

it("does not replace saved connections with defaults after a failed read", async () => {
  load.mockResolvedValue({ get, set, save: vi.fn() });
  get.mockRejectedValueOnce(new Error("read failed"));
  vi.useFakeTimers();
  try {
    await loadState();
    saveState();
    await vi.advanceTimersByTimeAsync(500);
    expect(set).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("restores a valid active tab if the saved tab no longer exists", async () => {
  load.mockResolvedValue({ get, set, save: vi.fn() });
  get.mockResolvedValue({ tabs: [{ key: "valid", kind: "file", title: "File" }], activeTab: "removed" });
  await loadState();
  expect(state.activeTab).toBe("valid");
});
