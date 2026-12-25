import { createRoot } from "solid-js";
import { expect, it, vi } from "vitest";
import { tellShellAboutTransfers } from "./quitTransfers";
import { endTask, startTask } from "./status";

const invoke = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@tauri-apps/api/core", async (original) => ({ ...(await original<object>()), invoke }));

it("tells the shell when the first transfer starts and when the last one ends", () => {
  createRoot((dispose) => {
    queueMicrotask(dispose);
    tellShellAboutTransfers();
  });
  const list = startTask("Loading…");
  const first = startTask("Uploading…", 0, () => {});
  const second = startTask("Uploading…", 0, () => {});
  endTask(list);
  endTask(first);
  expect(invoke.mock.calls).toEqual([["set_transfers_running", { running: true }]]);
  endTask(second);
  expect(invoke.mock.lastCall).toEqual(["set_transfers_running", { running: false }]);
});
