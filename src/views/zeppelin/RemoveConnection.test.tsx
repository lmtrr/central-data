// @vitest-environment jsdom
import { EditorView } from "@codemirror/view";
import { cleanup, render, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../../App";
import type { Connection } from "../../connections/types";
import { flushState, removeConnection, state, upsertConnection } from "../../store";
import { queryClient } from "../spark/query";

const store = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), save: vi.fn() }));
const api = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/plugin-store", () => ({ Store: { load: async () => store } }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("../../sidecar", () => ({ callSidecar: api }));

const SYNC_MS = 3000;
const connection = { id: "local", name: "Test", type: "zeppelin", url: "http://old", authType: "none" } as Connection;
const callsOf = (name: string) => api.mock.calls.filter(([method]) => method === name);

beforeEach(() => {
  store.get.mockResolvedValue({
    connections: [connection], activeTab: "note:local:n",
    tabs: [{ key: "note:local:n", kind: "note", title: "Report", connectionId: "local", noteId: "n" }],
  });
  api.mockImplementation(async method => {
    if (method === "zeppelin.note.get") return { id: "n", name: "Report", paragraphs: [{ id: "a", text: "original" }] };
    if (method === "zeppelin.live.open") return { sessionId: "live" };
    return null;
  });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

async function openNote() {
  const ui = render(() => <App />);
  await waitFor(() => expect(ui.container.querySelector(".cm-content")).toBeTruthy());
  await waitFor(() => expect(callsOf("zeppelin.live.open")).toHaveLength(1));
  await new Promise(resolve => setTimeout(resolve, 0));
  return EditorView.findFromDOM(ui.container.querySelector<HTMLElement>(".cm-content")!)!;
}

it("closes the open live note of a removed connection and saves the removal", async () => {
  const start = vi.spyOn(globalThis, "setInterval");
  const stop = vi.spyOn(globalThis, "clearInterval");
  await openNote();
  const timer = start.mock.results[start.mock.calls.findIndex(([, delay]) => delay === SYNC_MS)].value;
  upsertConnection({ ...connection, url: "http://new", username: "ann" });

  expect(() => removeConnection("local")).not.toThrow();

  expect(state.tabs).toEqual([]);
  expect(stop).toHaveBeenCalledWith(timer);
  expect(callsOf("zeppelin.live.close")).toEqual([
    ["zeppelin.live.close", expect.objectContaining({ sessionId: "live", url: "http://new", username: "ann" }), "local"],
  ]);
  await flushState();
  expect(store.set).toHaveBeenLastCalledWith("state", expect.objectContaining({ connections: [], tabs: [] }));
});

it("sends the last edit of an open note when its connection is removed", async () => {
  const editor = await openNote();
  editor.dispatch({ changes: { from: 0, insert: "new " } });
  expect(() => removeConnection("local")).not.toThrow();
  await waitFor(() => expect(callsOf("zeppelin.paragraph.update")).toEqual([
    ["zeppelin.paragraph.update", expect.objectContaining({ url: "http://old", text: "new original" }), "local"],
  ]));
});
