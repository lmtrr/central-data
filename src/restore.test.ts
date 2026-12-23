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

it.each([
  ["unknown version", { schemaVersion: 999, connections: [] }],
  ["invalid state", "broken"],
  ["duplicate connection IDs", { connections: [{ id: "a", name: "x" }, { id: "a", name: "y" }] }],
  ["empty connection ID", { connections: [{ id: "", name: "x" }] }],
  ["invalid connections", { connections: [null] }],
  ["invalid groups", { groups: "broken" }],
  ["invalid settings", { settings: [] }],
  ["invalid sidebar visibility", { sidebarVisible: "false" }],
  ["invalid tool window width", { toolWindowWidth: "wide" }],
  ["negative tool window width", { toolWindowWidth: -1 }],
])("does not overwrite a store with %s", async (_, value) => {
  set.mockClear();
  get.mockResolvedValue(value);
  vi.useFakeTimers();
  try {
    await loadState();
    saveState();
    await vi.advanceTimersByTimeAsync(500);
    expect(set).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});

it("does not restore a notebook under another notebook's draft key", async () => {
  load.mockResolvedValue({ get, set, save: vi.fn() });
  get.mockResolvedValue({ connections: [{ id: "a", type: "zeppelin", name: "Test" }],
    tabs: [{ kind: "note", key: "note:a:other", connectionId: "a", noteId: "orders", title: "Orders" }] });
  await loadState();
  expect(state.tabs).toHaveLength(0);
});

it("upgrades old settings without restoring duplicate or orphan notebook tabs", async () => {
  const tab = { key: "note:c:n", kind: "note", title: "Orders", connectionId: "c", noteId: "n" };
  const orphan = { ...tab, key: "note:gone:n", connectionId: "gone" };
  get.mockResolvedValue({ connections: [{ id: "c", type: "zeppelin", name: "Local", authType: "none" }],
    tabs: [orphan, tab, tab], activeTab: orphan.key, settings: { "zeppelin.wrap": true } });
  vi.useFakeTimers();
  try {
    await loadState();
    expect(state.tabs).toEqual([tab]);
    expect(state.activeTab).toBe(tab.key);
    expect(state.connections[0]).toMatchObject({ enabled: true, zeppelinAnonymous: true });
    saveState();
    await vi.advanceTimersByTimeAsync(500);
    expect(set).toHaveBeenLastCalledWith("state", expect.objectContaining({
      schemaVersion: 1, settings: expect.objectContaining({ "zeppelin.wrap": true }),
    }));
  } finally { vi.useRealTimers(); }
});

it("adds the scheme to a stored HDFS address", async () => {
  load.mockResolvedValue({ get, set, save: vi.fn() });
  get.mockResolvedValue({ connections: [{ id: "h", type: "hdfs", name: "HDFS", url: "nn:9870", dataNodeUrl: "dn:9864" }] });
  await loadState();
  expect(state.connections[0]).toMatchObject({ url: "http://nn:9870", dataNodeUrl: "http://dn:9864" });
});
