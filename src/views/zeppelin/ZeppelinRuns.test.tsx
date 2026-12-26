// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { EditorView } from "@codemirror/view";
import { cleanup, fireEvent, render, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import type { Connection } from "../../connections/types";
import { headerActions } from "../../breadcrumb";
import { messages, tasks } from "../../status";
import { setState } from "../../store";
import { dispatchSidecarNotification } from "../../sidecarEvents";
import { requestRefresh } from "../../refresh";
import { queryClient } from "../spark/query";
import ZeppelinView from "./ZeppelinView";

const api = vi.hoisted(() => vi.fn());
const notify = vi.hoisted(() => vi.fn());
const openUrl = vi.hoisted(() => vi.fn());
const appWindow = vi.hoisted(() => ({ focused: false }));
vi.mock("../../sidecar", () => ({ callSidecar: api }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ isFocused: async () => appWindow.focused }) }));
vi.mock("@tauri-apps/plugin-notification", () => ({ sendNotification: notify }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl }));

afterEach(() => {
  cleanup();
  queryClient.clear();
  localStorage.clear();
  appWindow.focused = false;
  for (const mock of [api, notify, openUrl]) mock.mockReset();
});

const connection = { id: "local", name: "Test", type: "zeppelin", url: "http://localhost/", zeppelinNotifySec: 0 } as Connection;
const wait = (ms = 10) => new Promise(resolve => setTimeout(resolve, ms));
const emit = (op: string, data: object) => dispatchSidecarNotification({
  method: "zeppelin.live.event", params: { sessionId: "live", op, data },
});
const status = (id: string, value: string) => emit("PARAGRAPH", { paragraph: { id, text: id, status: value } });

async function openNote(replies: Record<string, () => unknown> = {}) {
  const paragraphs = ["a", "b"].map(id => ({ id, status: "READY", text: id }));
  api.mockImplementation(async (method, params) => {
    if (replies[method]) return replies[method]();
    if (method === "zeppelin.note.get") return { id: "n", name: "Test", paragraphs };
    if (method === "zeppelin.paragraph.get") return paragraphs.find(p => p.id === params.paragraphId);
    if (method === "zeppelin.live.open") return { sessionId: "live" };
    return null;
  });
  setState({ activeTab: "test:n" });
  const ui = render(() => <><ZeppelinView conn={connection} noteId="n" tabKey="test:n" />{headerActions()}</>);
  await ui.findByLabelText("Select cell 2 for execution");
  await wait();
  return { ...ui, run: (i: number) => fireEvent.click(ui.container.querySelectorAll(".pg-glyph")[i]) };
}
const posted = () => waitFor(() => expect(api.mock.calls.some(([m]) => m === "zeppelin.paragraph.run")).toBe(true));

it.each([["FINISHED", "Run finished: Test"], ["ERROR", "Run failed: Test"], ["ABORT", "Run stopped: Test"]])("tells the real end status of a run: %s", async (end, title) => {
  const { run } = await openNote();
  run(0);
  await posted();
  status("a", "RUNNING");
  await wait();
  status("a", end);
  await waitFor(() => expect(notify).toHaveBeenCalledOnce());
  expect(notify.mock.calls[0][0].title).toBe(title);
});

it("sends one notification for a run that ends before the server answers the run request", async () => {
  const reply = Promise.withResolvers<null>();
  const { run } = await openNote({ "zeppelin.paragraph.run": () => reply.promise });
  run(0);
  await posted();
  await wait();
  status("a", "FINISHED");
  reply.resolve(null);
  await waitFor(() => expect(notify).toHaveBeenCalledOnce());
  status("b", "FINISHED");
  await wait();
  expect(notify).toHaveBeenCalledOnce();
});

it.each([["FINISHED", "Run finished: Test"], ["ERROR", "Run failed: Test"]])("sends one notification when a queue of cells ends: %s", async (end, title) => {
  const { getByLabelText, getByText } = await openNote();
  for (const i of [1, 2]) fireEvent.click(getByLabelText(`Select cell ${i} for execution`));
  fireEvent.click(getByText("Run selected (2)"));
  const runs = () => api.mock.calls.filter(([m]) => m === "zeppelin.paragraph.run").length;
  await waitFor(() => expect(runs()).toBe(1));
  status("a", "RUNNING");
  await wait();
  status("a", "FINISHED");
  await waitFor(() => expect(runs()).toBe(2));
  status("b", "RUNNING");
  await wait();
  status("b", end);
  await waitFor(() => expect(notify).toHaveBeenCalledOnce());
  expect(notify.mock.calls[0][0].title).toBe(title);
});

it("unlocks the notebook when a run ended while the live connection was opening", async () => {
  const opening = Promise.withResolvers<{ sessionId: string }>();
  let isRunning = true;
  // The app does not poll in a window without focus.
  appWindow.focused = true;
  let tick!: () => void;
  const original = globalThis.setInterval;
  const interval = vi.spyOn(globalThis, "setInterval").mockImplementation((fn, delay, ...args) => {
    if (delay === 3000) tick = fn as () => void;
    return original(fn, delay, ...args);
  });
  try {
    const paragraphs = ["a", "b"].map(id => ({ id, status: "FINISHED", text: id }));
    await openNote({
      "zeppelin.live.open": () => opening.promise,
      "zeppelin.note.jobs": () => ({ isRunning, paragraphs }),
    });
    tick();
    await waitFor(() => expect(api.mock.calls.some(([m]) => m === "zeppelin.note.jobs")).toBe(true));
    await wait();
    isRunning = false;
    opening.resolve({ sessionId: "live" });
    await wait();
    emit("NOTE", { note: { id: "n", name: "Test", paragraphs } });
    await wait();
    const before = messages().length;
    fireEvent.click(document.querySelector(".run-all")!);
    await waitFor(() => expect(api.mock.calls.some(([m]) => m === "zeppelin.note.runAll")).toBe(true));
    expect(messages()).toHaveLength(before);
  } finally { interval.mockRestore(); }
});

it("does not join cells that use different interpreters", async () => {
  const paragraphs = [{ id: "a", text: "%spark\nval a = 1" }, { id: "b", text: "%md\n# title" }];
  const { container, getByText } = await openNote({ "zeppelin.note.get": () => ({ id: "n", name: "Test", paragraphs }) });
  fireEvent.click(container.querySelector(".para-menu-btn")!);
  fireEvent.click(getByText(/^Join/));
  await waitFor(() => expect(messages().at(-1)?.text).toMatch(/different interpreters/));
  expect(api.mock.calls.some(([m]) => m === "zeppelin.paragraph.update" || m === "zeppelin.paragraph.delete")).toBe(false);
});

it("opens the notebook in the browser when the server address ends with a slash", async () => {
  const { getByTitle, findByText } = await openNote();
  fireEvent.click(getByTitle("More"));
  fireEvent.click(await findByText("Open in Browser"));
  expect(openUrl).toHaveBeenCalledWith("http://localhost/#/notebook/n");
});

it("keeps the wait for a run when an older note reply arrives after the start", async () => {
  const old = Promise.withResolvers<unknown>();
  let reads = 0;
  const note = { id: "n", name: "Test", paragraphs: ["a", "b"].map(id => ({ id, status: "READY", text: id })) };
  const reply = Promise.withResolvers<null>();
  const { run } = await openNote({
    "zeppelin.note.get": () => ++reads === 1 ? note : old.promise,
    "zeppelin.paragraph.run": () => reply.promise,
  });
  requestRefresh("test:n");
  await waitFor(() => expect(reads).toBe(2));
  run(0);
  await posted();
  old.resolve(structuredClone(note));
  await wait();
  reply.resolve(null);
  await wait();
  expect(notify).not.toHaveBeenCalled();
  status("a", "RUNNING");
  await wait();
  status("a", "ERROR");
  await waitFor(() => expect(notify).toHaveBeenCalledOnce());
  expect(notify.mock.calls[0][0].title).toBe("Run failed: Test");
});

it("reports the first run when an overlapping run cannot start", async () => {
  const second = Promise.withResolvers<null>();
  let posts = 0;
  const { run } = await openNote({ "zeppelin.paragraph.run": () => ++posts === 1 ? null : second.promise });
  run(0);
  await posted();
  status("a", "RUNNING");
  await wait();
  run(1);
  await waitFor(() => expect(posts).toBe(2));
  status("a", "FINISHED");
  second.reject(new Error("offline"));
  await waitFor(() => expect(notify).toHaveBeenCalledTimes(2));
  const titles = notify.mock.calls.map(([message]) => message.title);
  expect(titles.sort()).toEqual(["Run failed: b", "Run finished: Test"]);
});

it("sends no end notification for a running cell that was removed", async () => {
  const { run } = await openNote();
  run(0);
  await posted();
  status("a", "RUNNING");
  await wait();
  emit("PARAGRAPH_REMOVED", { id: "a" });
  await wait();
  expect(notify).not.toHaveBeenCalled();
});

it("tells the user when a remote change stops the queue", async () => {
  const { getByLabelText, getByText } = await openNote();
  for (const i of [1, 2]) fireEvent.click(getByLabelText(`Select cell ${i} for execution`));
  fireEvent.click(getByText("Run selected (2)"));
  await posted();
  emit("PARAGRAPH_ADDED", { index: 2, paragraph: { id: "c", text: "c", status: "READY" } });
  status("a", "RUNNING");
  await wait();
  status("a", "FINISHED");
  await waitFor(() => expect(notify).toHaveBeenCalledOnce());
  expect(notify.mock.calls[0][0].title).toBe("Run stopped: Test");
});

it("checks the run state again after a failed check", async () => {
  let checks = 0;
  const { container } = await openNote({ "zeppelin.note.jobs": () => {
    if (++checks === 1) throw new Error("503");
    return { isRunning: false, paragraphs: [] };
  } });
  vi.useFakeTimers();
  try {
    emit("NOTE_RUNNING_STATUS", { status: true });
    emit("NOTE", { note: { id: "n", name: "Test", paragraphs: [{ id: "a", status: "FINISHED", text: "a" }] } });
    await vi.advanceTimersByTimeAsync(3500);
    expect(checks).toBe(2);
    fireEvent.click(container.querySelector(".run-all")!);
    await vi.advanceTimersByTimeAsync(10);
  } finally { vi.useRealTimers(); }
  expect(api.mock.calls.some(([m]) => m === "zeppelin.note.runAll")).toBe(true);
});

it("starts a run without the progress of the previous run", async () => {
  await openNote();
  status("a", "RUNNING");
  emit("PROGRESS", { id: "a", progress: 95 });
  await waitFor(() => expect(tasks()[0]?.progress).toBe(0.95));
  status("a", "FINISHED");
  await waitFor(() => expect(tasks()).toHaveLength(0));
  status("a", "RUNNING");
  await waitFor(() => expect(tasks()).toHaveLength(1));
  expect(tasks()[0].progress).toBeUndefined();
});

it("keeps the old output and sends no notification when the read before a run fails", async () => {
  const old = { id: "a", text: "a", status: "FINISHED", results: { code: "SUCCESS", msg: [{ type: "TEXT", data: "old output" }] } };
  const { run, findByText, getByLabelText } = await openNote({
    "zeppelin.live.open": () => null,
    "zeppelin.note.get": () => ({ id: "n", name: "Test", paragraphs: [old, { id: "b", text: "b" }] }),
    "zeppelin.paragraph.get": () => { throw new Error("no answer"); },
  });
  await findByText("old output");
  run(0);
  await waitFor(() => expect(messages().at(-1)?.text).toBe("The run did not start. Error: no answer"));
  await findByText("old output");
  expect(getByLabelText("Run cell 1").classList.contains("pg-glyph")).toBe(true);
  expect(notify).not.toHaveBeenCalled();
  expect(api.mock.calls.some(([method]) => method === "zeppelin.paragraph.run")).toBe(false);
});

it.each(["RUNNING", "FINISHED"])("shows the run (%s) when only the answer to the run request is lost", async end => {
  const { run, findByText, queryByText, getByLabelText } = await openNote({
    "zeppelin.paragraph.run": () => { throw new Error("timed out"); },
    "zeppelin.paragraph.get": () => ({
      id: "a", text: "a", status: end, dateStarted: "2026-12-26 10:00:00", results: { code: "SUCCESS", msg: [{ type: "TEXT", data: "new output" }] },
    }),
  });
  run(0);
  await findByText("new output");
  expect(queryByText("timed out", { exact: false })).toBeNull();
  expect(getByLabelText(end === "RUNNING" ? "Cancel cell 1" : "Run cell 1")).toBeTruthy();
});

it("does not save newer text before the server has the run request", async () => {
  const reply = Promise.withResolvers<null>();
  const { run, container } = await openNote({ "zeppelin.paragraph.run": () => reply.promise });
  run(0);
  await posted();
  const editor = EditorView.findFromDOM(container.querySelector<HTMLElement>(".cm-content")!)!;
  editor.dispatch({ changes: { from: 0, insert: "new " } });
  fireEvent.blur(editor.contentDOM);
  await wait(50);
  const saves = () => api.mock.calls.filter(([method]) => method === "zeppelin.paragraph.update");
  expect(saves()).toHaveLength(0);
  reply.resolve(null);
  await waitFor(() => expect(saves()[0]?.[1].text).toBe("new a"));
});
