// @vitest-environment jsdom
import { render } from "@solidjs/testing-library";
import { onCleanup, Show } from "solid-js";
import { expect, it, vi } from "vitest";
import { removeConnection } from "./connections/changes";
import { connectionById, flushState, setState, state } from "./store";
import { openTab } from "./tabs";

const store = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), save: vi.fn() }));
vi.mock("@tauri-apps/plugin-store", () => ({ Store: { load: async () => store } }));

it("removes and saves a connection although the cleanup of its view fails", async () => {
  setState("connections", [{ id: "c1", name: "lab", type: "zeppelin", authType: "none" }]);
  openTab({ key: "note:c1:1", kind: "note", title: "Report", connectionId: "c1", noteId: "1" });
  await flushState();
  const View = () => { onCleanup(() => { throw new Error("broken view"); }); return null; };
  render(() => <Show when={connectionById("c1")}>{_conn => <View />}</Show>);

  expect(() => removeConnection("c1")).toThrow("broken view");

  expect(state.tabs).toEqual([]);
  await flushState();
  expect(store.set).toHaveBeenLastCalledWith("state", expect.objectContaining({ connections: [], tabs: [] }));
});
