// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { EditorView } from "@codemirror/view";
import { cleanup, fireEvent, render, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import type { Connection } from "../../connections/types";
import { NOTES_CHANGED_EVENT } from "../../dragdrop";
import { requestFind } from "../../find";
import { headerActions } from "../../breadcrumb";
import { dialogRequest, resolveDialog } from "../../dialogs";
import { clearMessages, messages } from "../../status";
import { setState, state } from "../../store";
import { requestAppSelection } from "../../viewRequests";
import { dispatchSidecarNotification } from "../../sidecarEvents";
import { notebookDrafts } from "../../zeppelin/drafts";
import { watchIndex } from "../../zeppelin/indexEvents";
import { archiveRevision, clearRevisions, revisions } from "../../zeppelin/history";
import { queryClient } from "../spark/query";
import ZeppelinView from "./ZeppelinView";

const api = vi.hoisted(() => vi.fn());
vi.mock("../../sidecar", () => ({ callSidecar: api }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

afterEach(() => {
  cleanup();
  queryClient.clear();
  clearMessages();
  localStorage.clear();
  api.mockReset();
});

const connection = { id: "local", name: "Test", type: "zeppelin", url: "http://localhost" } as Connection;

it("defers large notebook cards until they approach the viewport", async () => {
  const observers = new Map<Element, (entries: Partial<IntersectionObserverEntry>[]) => void>();
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private callback: (entries: Partial<IntersectionObserverEntry>[]) => void) {}
    observe(el: Element) { observers.set(el, this.callback); }
    unobserve(el: Element) { observers.delete(el); }
    disconnect() {}
  });
  const paragraphs = Array.from({ length: 1000 }, (_, i) => ({ id: `p${i}`, text: `print(${i})` }));
  api.mockImplementation(async method => method === "zeppelin.note.get" ? { id: "n", name: "Test", paragraphs } : null);
  try {
    const ui = render(() => <ZeppelinView conn={connection} noteId="n" tabKey="test:n" />);
    await waitFor(() => expect(ui.container.querySelector(".pblock")).toBeTruthy());
    expect(ui.container.querySelectorAll(".pblock")).toHaveLength(1);
    const target = ui.container.querySelector('.cell-placeholder[data-cell="p5"]')!;
    observers.get(target)!([{ target, isIntersecting: true }]);
    expect(ui.container.querySelectorAll(".pblock")).toHaveLength(2);
    ui.unmount();
  } finally { vi.unstubAllGlobals(); }
});

it.each([true, false])("checks the generated query before submitting an explorer cell (unchanged: %s)", async unchanged => {
  const text = "%spark.sql\nSHOW CATALOGS";
  const run = vi.fn();
  api.mockImplementation(async (method, params) => {
    if (method === "zeppelin.note.get") return { id: "n", name: "Test", paragraphs: [] };
    if (method === "zeppelin.paragraph.add") return "added";
    if (method === "zeppelin.paragraph.get") return { id: "added", status: "READY", text: unchanged ? text : "changed" };
    if (method === "zeppelin.paragraph.run") run(params.paragraphId);
    return null;
  });
  setState({ activeTab: "test:n" });
  const { getByTitle, findByText } = render(() => <><ZeppelinView conn={connection} noteId="n" tabKey="test:n" />{headerActions()}</>);
  fireEvent.click(getByTitle("More"));
  fireEvent.click(await findByText("Data Explorer"));
  fireEvent.click(await findByText("Load catalogs"));
  await waitFor(() => expect(api).toHaveBeenCalledWith("zeppelin.paragraph.get", expect.objectContaining({ paragraphId: "added" }), "local"));
  expect(api).toHaveBeenCalledWith("zeppelin.paragraph.add", expect.objectContaining({ text }), "local");
  if (unchanged) await waitFor(() => expect(run).toHaveBeenCalledExactlyOnceWith("added"));
  else expect(run).not.toHaveBeenCalled();
});

async function queueNote() {
  const runs: string[] = [];
  const cells = ["a", "b", "c", "d"].map(id => ({ id, status: "READY", text: id, config: { enabled: id !== "b" } }));
  api.mockImplementation(async (method, params) => {
    if (method === "zeppelin.note.get") return { id: "n", name: "Test", paragraphs: cells };
    if (method === "zeppelin.live.open") return { sessionId: "queue" };
    if (method === "zeppelin.paragraph.run") runs.push(params.paragraphId);
    return null;
  });
  const ui = render(() => <ZeppelinView conn={connection} noteId="n" tabKey="test:n" />);
  await ui.findByLabelText("Select cell 4 for execution");
  const status = (id: string, value: string) => dispatchSidecarNotification({ method: "zeppelin.live.event", params: {
    sessionId: "queue", op: "PARAGRAPH", data: { paragraph: { id, text: id, status: value } },
  } });
  return { ...ui, runs, status };
}

it("shows the usages of a second name while the panel is open", async () => {
  const paragraphs = ["total = 1", "price = 2"].map((text, i) => ({ id: String(i), text }));
  api.mockImplementation(async method => method === "zeppelin.note.get" ? { id: "n", name: "Test", paragraphs } : null);
  const { container, getByLabelText } = render(() => <ZeppelinView conn={connection} noteId="n" tabKey="test:usages" />);
  await waitFor(() => expect(container.querySelectorAll(".cm-content")).toHaveLength(2));
  const search = () => (getByLabelText("Search notebook") as HTMLInputElement).value;
  const editors = [...container.querySelectorAll<HTMLElement>(".cm-content")];
  for (const [i, name] of ["total", "price"].entries()) {
    fireEvent.click(editors[i]);
    editors[i].focus();
    fireEvent.keyDown(editors[i], { altKey: true, shiftKey: true, code: "KeyU", key: "U" });
    await waitFor(() => expect(search()).toBe(name));
  }
});

it("finds whole-name usages and visits the previous and next cursor locations", async () => {
  const paragraphs = ["total = 1", "print(total)", "subtotal = Total"].map((text, i) => ({ id: String(i), text }));
  api.mockImplementation(async method => method === "zeppelin.note.get" ? { id: "n", name: "Test", paragraphs } : null);
  setState({ activeTab: "test:n" });
  const { container, getByTitle, getByLabelText } = render(() => <><ZeppelinView conn={connection} noteId="n" tabKey="test:n" />{headerActions()}</>);
  await waitFor(() => expect(container.querySelectorAll(".cm-content")).toHaveLength(3));
  const editor = (i: number) => EditorView.findFromDOM(container.querySelectorAll<HTMLElement>(".cm-content")[i])!;
  editor(0).focus();
  editor(0).dispatch({ selection: { anchor: 2 } });
  fireEvent.keyDown(editor(0).contentDOM, { altKey: true, shiftKey: true, code: "KeyU", key: "U" });
  expect((getByLabelText("Search notebook") as HTMLInputElement).value).toBe("total");
  const hits = container.querySelectorAll(".note-hit");
  expect(hits).toHaveLength(2);
  fireEvent.click(hits[1]);
  await waitFor(() => expect(editor(1).state.selection.main.head).toBe(11));
  fireEvent.click(getByTitle("Previous code location"));
  await waitFor(() => expect(editor(0).hasFocus).toBe(true));
  expect(editor(0).state.selection.main.head).toBe(2);
  fireEvent.click(getByTitle("Next code location"));
  await waitFor(() => expect(editor(1).hasFocus).toBe(true));
  expect(editor(1).state.selection.main.head).toBe(11);
});

it("keeps one copy per selection and clears the notebook clipboard list", async () => {
  setState({ activeTab: "test:n" });
  const { editor, getByText } = await draftNote();
  const { getByTitle } = render(() => <>{headerActions()}</>);
  editor.dispatch({ selection: { anchor: 0, head: 4 } });
  for (let i = 0; i < 2; i++) fireEvent.copy(editor.contentDOM, { clipboardData: { clearData() {}, setData() {} } });
  fireEvent.click(getByTitle("More"));
  fireEvent.click(getByText("Copied Text"));
  expect(getByText("orig", { selector: ".popup *" })).toBeTruthy();
  fireEvent.click(getByText("Clear Copied Text"));
  fireEvent.click(getByTitle("More"));
  expect(getByText("Copied Text").closest(".item")?.classList.contains("disabled")).toBe(true);
});

it("duplicates the current buffer without results or execution state", async () => {
  const { editor, container, getByText } = await draftNote();
  editor.dispatch({ changes: { from: 0, insert: "new " } });
  fireEvent.click(container.querySelector(".para-menu-btn")!);
  fireEvent.click(getByText("Duplicate Cell"));
  const add = api.mock.calls.find(([method]) => method === "zeppelin.paragraph.add")!;
  expect(add[1]).toMatchObject({ index: 1, text: "new original" });
  expect(add[1]).not.toHaveProperty("results");
  expect(add[1]).not.toHaveProperty("status");
});

it("pastes checked cells in notebook order, not selection order", async () => {
  const { getByLabelText, container, getByText } = await queueNote();
  for (const i of [4, 1]) fireEvent.click(getByLabelText(`Select cell ${i} for execution`));
  fireEvent.click(getByText("Copy selected"));
  fireEvent.click(container.querySelectorAll(".para-menu-btn")[1]);
  api.mockResolvedValueOnce("new1").mockResolvedValueOnce("new2");
  fireEvent.click(getByText("Paste Below (2)"));
  const adds = () => api.mock.calls.filter(([m]) => m === "zeppelin.paragraph.add").map(([, p]) => [p.index, p.text]);
  await waitFor(() => expect(adds()).toEqual([[2, "a"], [3, "d"]]));
});

it.each([true, false])("cuts the first cell only after the second is confirmed (insert: %s)", async success => {
  const text = "%pyspark\nfirst()\nsecond()";
  const save = vi.fn();
  const added = Promise.withResolvers<string>();
  api.mockImplementation(async (method, params) => {
    if (method === "zeppelin.note.get") return { id: "n", name: "Demo", paragraphs: [{ id: "a", text }] };
    if (method === "zeppelin.paragraph.add") return added.promise;
    if (method === "zeppelin.paragraph.update") save(params.text);
    return null;
  });
  const { container, getByText } = render(() => <ZeppelinView conn={connection} noteId="n" tabKey="test:n" />);
  await waitFor(() => expect(container.querySelector(".cm-content")).toBeTruthy());
  const view = EditorView.findFromDOM(container.querySelector<HTMLElement>(".cm-content")!)!;
  view.dispatch({ selection: { anchor: text.indexOf("second") } });
  fireEvent.click(container.querySelector(".para-menu-btn")!);
  fireEvent.click(getByText("Split at Cursor"));
  await waitFor(() => expect(api).toHaveBeenCalledWith("zeppelin.paragraph.add",
    expect.objectContaining({ index: 1, text: "%pyspark\nsecond()" }), connection.id));
  expect(save).not.toHaveBeenCalled();
  if (success) added.resolve("new");
  else added.reject(new Error("offline"));
  await waitFor(() => expect(api.mock.calls.filter(([m]) => m === "zeppelin.note.get").length).toBeGreaterThan(1));
  if (success) expect(save).toHaveBeenCalledWith("%pyspark\nfirst()");
  else expect(save).not.toHaveBeenCalled();
});

it.each([null, { id: "n" }, { id: "wrong", name: "Another", paragraphs: [{ id: "a", text: "wrong" }] }])(
  "rejects invalid notebook responses before draft recovery: %j", async response => {
  api.mockImplementation(async method => method === "zeppelin.note.get" ? response : null);
  const ui = render(() => <ZeppelinView conn={connection} noteId="n" tabKey="test:n" />);
  await ui.findByText(/server did not return the requested notebook/);
  expect(ui.container.querySelector(".pblock")).toBeNull();
});

it.each(["confirm", "failure", "success"])("keeps new output received during clear: %s", async phase => {
  const pending = Promise.withResolvers<void>();
  const cell = (data: string) => ({ id: "a", text: "a", status: "FINISHED", results: { msg: [{ type: "TEXT", data }] } });
  api.mockImplementation(async method => {
    if (method === "zeppelin.note.get") return { id: "n", name: "Test", paragraphs: [cell("old output")] };
    if (method === "zeppelin.live.open") return { sessionId: "clear" };
    if (method === "zeppelin.note.clear") return pending.promise;
  });
  setState({ activeTab: "test:n" });
  const ui = render(() => <><ZeppelinView conn={connection} noteId="n" tabKey="test:n" />{headerActions()}</>);
  await ui.findByText("old output");
  fireEvent.click(ui.getByTitle("Clear all outputs"));
  const update = () => dispatchSidecarNotification({ method: "zeppelin.live.event", params: {
    sessionId: "clear", op: "PARAGRAPH", data: { paragraph: cell("new output") },
  } });
  if (phase === "confirm") update();
  resolveDialog(true);
  await new Promise(resolve => setTimeout(resolve, 0));
  if (phase !== "confirm") update();
  if (phase === "failure") pending.reject(new Error("offline"));
  else pending.resolve();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(ui.queryByText("new output")).toBeTruthy();
});

it("keeps the header buttons during live output, so a click between two events is not lost", async () => {
  setState({ activeTab: "test:n" });
  const ui = await queueNote();
  const header = render(() => <>{headerActions()}</>);
  const stop = header.getByTitle("Stop all");
  ui.status("a", "RUNNING");
  await waitFor(() => expect(ui.container.querySelector(".pblock.running")).toBeTruthy());
  expect(header.getByTitle("Stop all")).toBe(stop);
});

it("stops the queue when a full live snapshot reports a failed cell", async () => {
  const ui = await queueNote();
  fireEvent.click(ui.getByLabelText("Select cell 1 for execution"));
  fireEvent.click(ui.getByText("Run selected (1)"));
  await waitFor(() => expect(ui.runs).toEqual(["a"]));
  dispatchSidecarNotification({ method: "zeppelin.live.event", params: {
    sessionId: "queue", op: "NOTE", data: { note: { id: "n", paragraphs: [{ id: "a", text: "a", status: "ERROR" }] } },
  } });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(ui.container.querySelector(".run-queue [role=status]")).toBeNull();
});

it("warns about an interrupted queue on reopen without replaying any submissions", async () => {
  const first = await queueNote();
  fireEvent.click(first.getByLabelText("Select cell 1 for execution"));
  fireEvent.click(first.getByText("Run selected (1)"));
  await waitFor(() => expect(first.runs).toEqual(["a"]));
  first.unmount();
  queryClient.clear();
  const reopened = await queueNote();
  expect(reopened.getByText("Review last submission")).toBeTruthy();
  fireEvent.click(reopened.getByText("Dismiss queue warning"));
  expect(reopened.queryByText("Review last submission")).toBeNull();
  expect(reopened.runs).toEqual([]);
});

it("stores run times only on request and removes them when disabled", async () => {
  const cell = { id: "a", text: "private_code()", status: "FINISHED", dateStarted: "2026-01-01T00:00:00Z", dateFinished: "2026-01-01T00:00:05Z" };
  api.mockImplementation(async method => {
    if (method === "zeppelin.live.open") return { sessionId: "times" };
    if (method === "zeppelin.note.get") return { id: "n", name: "Test", paragraphs: [cell] };
    return null;
  });
  setState({ activeTab: "test:n" });
  const mount = () => render(() => <><ZeppelinView conn={connection} noteId="n" tabKey="test:n" />{headerActions()}</>);
  const first = mount();
  await first.findByLabelText("Select cell 1 for execution");
  fireEvent.click(await first.findByTitle("More"));
  fireEvent.click(first.getByText("Run History"));
  const box = await first.findByLabelText("Keep run times on this device");
  expect(localStorage.getItem("zeppelin.runTimes:test:n")).toBeNull();
  fireEvent.click(box);
  const saved = localStorage.getItem("zeppelin.runTimes:test:n")!;
  expect(saved).toContain(cell.dateFinished);
  expect(saved).not.toContain("private_code");
  first.unmount();
  queryClient.clear();
  const second = mount();
  await second.findByLabelText("Select cell 1 for execution");
  fireEvent.click(await second.findByTitle("More"));
  fireEvent.click(second.getByText("Run History"));
  const restored = await second.findByLabelText("Keep run times on this device") as HTMLInputElement;
  expect(restored.checked).toBe(true);
  dispatchSidecarNotification({ method: "zeppelin.live.event", params: {
    sessionId: "times", op: "PARAGRAPH", data: { paragraph: { ...cell, dateStarted: "2026-01-01T00:01:00Z", dateFinished: "2026-01-01T00:01:07Z" } },
  } });
  await waitFor(() => expect(second.container.querySelectorAll(".note-hit")).toHaveLength(2));
  fireEvent.click(second.getByLabelText("Keep run times on this device"));
  expect(localStorage.getItem("zeppelin.runTimes:test:n")).toBeNull();
});

it("restores a saved selection on request without running cells", async () => {
  const first = await queueNote();
  fireEvent.click(first.getByLabelText("Select cell 3 for execution"));
  fireEvent.click(first.getByText("Save selection"));
  first.unmount();
  queryClient.clear();
  const next = await queueNote();
  expect(next.queryByText("Run selected (1)")).toBeNull();
  fireEvent.click(next.getByText("Restore selection (1)"));
  expect((next.getByLabelText("Select cell 3 for execution") as HTMLInputElement).checked).toBe(true);
  fireEvent.click(next.getByText("Forget selection"));
  expect(next.queryByText("Restore selection (1)")).toBeNull();
  expect(next.runs).toEqual([]);
});

it("stops before submitting another cell after a remote reorder", async () => {
  const ui = await queueNote();
  for (const index of [1, 3]) fireEvent.click(ui.getByLabelText(`Select cell ${index} for execution`));
  fireEvent.click(ui.getByText("Run selected (2)"));
  await waitFor(() => expect(ui.runs).toEqual(["a"]));
  ui.status("a", "RUNNING");
  dispatchSidecarNotification({ method: "zeppelin.live.event", params: {
    sessionId: "queue", op: "PARAGRAPH_MOVED", data: { id: "c", index: 0 },
  } });
  ui.status("a", "FINISHED");
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(ui.runs).toEqual(["a"]);
  expect(ui.container.querySelector(".run-queue [role=status]")).toBeNull();
});

it("runs through the anchor in order and skips disabled cells", async () => {
  const { runs, status, container, getByText } = await queueNote();
  fireEvent.click(container.querySelectorAll(".para-menu-btn")[2]);
  fireEvent.click(getByText("Run Through This Cell"));
  await waitFor(() => expect(runs).toEqual(["a"]));
  for (const id of ["a", "c"]) {
    await waitFor(() => expect(runs).toContain(id));
    status(id, "RUNNING");
    status(id, "FINISHED");
  }
  await waitFor(() => expect(container.querySelector(".run-queue [role=status]")).toBeNull());
  expect(runs).toEqual(["a", "c"]);
});

it("runs checked cells in notebook order and stops on error", async () => {
  const { runs, status, getByText, getByLabelText, container } = await queueNote();
  for (const i of [4, 3, 1]) fireEvent.click(getByLabelText(`Select cell ${i} for execution`));
  fireEvent.click(getByText("Run selected (3)"));
  await waitFor(() => expect(runs).toEqual(["a"]));
  status("a", "RUNNING");
  expect(runs).toEqual(["a"]);
  status("a", "FINISHED");
  await waitFor(() => expect(runs).toEqual(["a", "c"]));
  status("c", "ERROR");
  await waitFor(() => expect(container.querySelector(".run-queue [role=status]")).toBeNull());
  expect(runs).toEqual(["a", "c"]);
});

it.each([["Above", 3, "a"], ["Below", 0, "c"]] as const)("Run %s runs no anchor and no disabled cells and cancels the queue", async (range, anchor, first) => {
  const { runs, status, container, getByText } = await queueNote();
  fireEvent.click(container.querySelectorAll(".para-menu-btn")[anchor]);
  fireEvent.click(getByText(`Run ${range}`));
  await waitFor(() => expect(runs).toEqual([first]));
  fireEvent.click(getByText("Stop queue"));
  await waitFor(() => expect(api).toHaveBeenCalledWith("zeppelin.paragraph.cancel", expect.objectContaining({ paragraphId: first }), connection.id));
  status(first, "FINISHED");
  expect(runs).toEqual([first]);
});

it("still sends a requested stop when submission loses its reply", async () => {
  const ui = await queueNote();
  const pending = Promise.withResolvers<void>();
  api.mockImplementation(async method => method === "zeppelin.paragraph.run" ? pending.promise : null);
  fireEvent.click(ui.getByLabelText("Select cell 1 for execution"));
  fireEvent.click(ui.getByText("Run selected (1)"));
  await waitFor(() => expect(api).toHaveBeenCalledWith("zeppelin.paragraph.run", expect.anything(), connection.id));
  fireEvent.click(ui.getByText("Stop queue"));
  pending.reject(new Error("lost reply"));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(api).toHaveBeenCalledWith("zeppelin.paragraph.cancel", expect.objectContaining({ paragraphId: "a" }), connection.id);
});

it("does not start a range with an unresolved draft", async () => {
  const drafts = notebookDrafts(connection.id, "n", vi.fn());
  drafts.edit({ id: "c", text: "c" }, { text: "unsaved" });
  drafts.flush();
  const { container, runs, getByText } = await queueNote();
  fireEvent.click(container.querySelectorAll(".para-menu-btn")[3]);
  fireEvent.click(getByText("Run Above"));
  await Promise.resolve();
  expect(container.querySelector(".run-queue")).toBeNull();
  expect(runs).toEqual([]);
});

async function draftNote() {
  const save = vi.fn();
  api.mockImplementation(async (method, params) => {
    if (method === "zeppelin.note.get") return { id: "n", name: "Test", paragraphs: [{ id: "a", text: "original" }] };
    if (method === "zeppelin.live.open") return { sessionId: "live" };
    if (method === "zeppelin.paragraph.get") return { id: "a", text: "original" };
    if (method === "zeppelin.paragraph.update") save(params);
    return null;
  });
  const mounted = render(() => <ZeppelinView conn={connection} noteId="n" tabKey="test:n" />);
  await waitFor(() => expect(mounted.container.querySelector(".cm-content")).toBeTruthy());
  const editor = EditorView.findFromDOM(mounted.container.querySelector(".cm-content")!)!;
  return { ...mounted, editor, save };
}

it.each([
  ["Command+F", () => requestFind("test:n")],
  ["Shift+Command+F", (cell: HTMLElement) => fireEvent.keyDown(cell, { key: "F", code: "KeyF", shiftKey: true, metaKey: true })],
])("opens the search of the notebook with %s, and goes back to an open search", async (_, find) => {
  const { editor, getByLabelText } = await draftNote();
  find(editor.contentDOM);
  const input = getByLabelText<HTMLInputElement>("Search notebook");
  expect(document.activeElement).toBe(input);
  fireEvent.input(input, { target: { value: "df.x" } });
  editor.focus();
  find(editor.contentDOM);
  expect(document.activeElement).toBe(getByLabelText("Search notebook"));
  expect(getByLabelText<HTMLInputElement>("Search notebook").value).toBe("df.x");
});

it("replaces only the selected literal match and lets the editor undo it", async () => {
  const { undo } = await import("@codemirror/commands");
  const { editor, getByLabelText, getByText } = await draftNote();
  editor.dispatch({ changes: { from: 0, to: 8, insert: "df.x df.x" } });
  fireEvent.keyDown(editor.contentDOM, { key: "F", code: "KeyF", shiftKey: true, ctrlKey: true });
  const input = getByLabelText("Search notebook");
  fireEvent.input(input, { target: { value: "df.x" } });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.input(getByLabelText("Replacement"), { target: { value: "df.y" } });
  fireEvent.click(getByText("Replace selected"));
  await waitFor(() => expect(editor.state.doc.toString()).toBe("df.x df.y"));
  undo(editor);
  expect(editor.state.doc.toString()).toBe("df.x df.x");
});

it("jumps to a symbol in a different cell and lists failed cells and recent visits", async () => {
  api.mockImplementation(async method => method === "zeppelin.note.get" ? { id: "n", name: "Test", paragraphs: [
    { id: "a", text: "1", status: "ERROR" }, { id: "b", text: "%pyspark\ndef prepare(): pass" },
  ] } : null);
  const { container, getByText } = render(() => <ZeppelinView conn={connection} noteId="n" tabKey="test:n" />);
  await waitFor(() => expect(container.querySelector(".cm-content")).toBeTruthy());
  const open = () => fireEvent.keyDown(container.querySelector(".zeppelin-view")!, { key: "O", code: "KeyO", shiftKey: true, ctrlKey: true });
  open();
  fireEvent.click(getByText("prepare", { selector: ".note-hit" }));
  await waitFor(() => expect(container.querySelector(".note-nav")).toBeNull());
  const view = EditorView.findFromDOM(container.querySelectorAll<HTMLElement>(".cm-content")[1])!;
  expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe("prepare");
  open();
  fireEvent.click(getByText("Recent"));
  expect(container.querySelector(".note-hit")?.textContent).toContain("Cell 2");
  fireEvent.click(getByText("Problems"));
  expect(container.querySelector(".note-hit")?.textContent).toContain("Execution failed");
});

it("keeps a confirmed save when an index listener fails", async () => {
  const ui = await draftNote();
  const refreshed = vi.fn();
  render(() => {
    watchIndex(() => { throw new Error("index unavailable"); });
    watchIndex(refreshed);
    return null;
  });
  ui.editor.dispatch({ changes: { from: 0, insert: "saved " } });
  fireEvent.blur(ui.editor.contentDOM);
  await waitFor(() => expect(ui.save).toHaveBeenCalledOnce());
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(ui.queryByText("Retry save")).toBeNull();
  expect(refreshed).toHaveBeenCalledWith(connection.id);
  expect(localStorage.length).toBe(0);
});

it("keeps the saved code when a read that started during the save gives the old code", async () => {
  const { editor } = await draftNote();
  const answers: Record<string, (value: unknown) => void> = {};
  api.mockImplementation((method: string) => new Promise(resolve => { answers[method] = resolve; }));
  editor.dispatch({ changes: { from: 0, insert: "new " } });
  fireEvent.blur(editor.contentDOM);
  await waitFor(() => expect(answers["zeppelin.paragraph.update"]).toBeTruthy());
  void queryClient.invalidateQueries();
  await waitFor(() => expect(answers["zeppelin.note.get"]).toBeTruthy());
  answers["zeppelin.paragraph.update"](null);
  await new Promise(resolve => setTimeout(resolve, 0));
  answers["zeppelin.note.get"]({ id: "n", name: "Renamed", paragraphs: [{ id: "a", text: "original", status: "FINISHED" }] });
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(editor.state.doc.toString()).toBe("new original");
});

it("keeps the saved code when a result read that started during the save gives the old code", async () => {
  const { editor, container } = await draftNote();
  const cell = { id: "a", text: "original" };
  const save = Promise.withResolvers<null>();
  const result = Promise.withResolvers<unknown>();
  api.mockImplementation(async method => {
    if (method === "zeppelin.paragraph.update") return save.promise;
    if (method === "zeppelin.paragraph.get") return result.promise;
    if (method === "zeppelin.note.get") return { id: "n", name: "Test", paragraphs: [{ ...cell, status: "RUNNING" }] };
    if (method === "zeppelin.note.jobs") return { isRunning: false, paragraphs: [{ id: "a", status: "FINISHED" }] };
  });
  const called = (name: string) => api.mock.calls.some(([method]) => method === name);
  editor.dispatch({ changes: { from: 0, insert: "new " } });
  fireEvent.blur(editor.contentDOM);
  await waitFor(() => expect(called("zeppelin.paragraph.update")).toBe(true));
  dispatchSidecarNotification({ method: "zeppelin.live.event", params: { sessionId: "live", op: "CLOSED", data: {} } });
  await waitFor(() => expect(called("zeppelin.paragraph.get")).toBe(true));
  save.resolve(null);
  await new Promise(resolve => setTimeout(resolve, 0));
  result.resolve({ ...cell, status: "FINISHED", results: { code: "SUCCESS", msg: [{ type: "TEXT", data: "run output" }] } });
  await waitFor(() => expect(container.textContent).toContain("run output"));
  expect(editor.state.doc.toString()).toBe("new original");
});

it("shows the draft for review when a cell goes away after a failed save and comes back", async () => {
  const { editor, container, save, findByText } = await draftNote();
  save.mockImplementationOnce(() => { throw new Error("HTTP 404"); });
  editor.dispatch({ changes: { from: 0, insert: "my " } });
  fireEvent.blur(editor.contentDOM);
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  await findByText("Recovered local draft", { exact: false });
  await waitFor(() => expect(container.querySelector(".cm-content")).toBeTruthy());
  const current = EditorView.findFromDOM(container.querySelector<HTMLElement>(".cm-content")!)!;
  expect(current.state.doc.toString()).toBe("my original");
});

it.each(["NOTE", "PARAGRAPH_ADDED", "read"])("shows the draft with the newest text when a removed cell comes back via %s", async path => {
  const { editor, container, save, findByText, getByText } = await draftNote();
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("unavailable"); });
  try {
    const cell = { id: "a", text: "original" };
    const note = (paragraphs: object[]) => ({ id: "n", name: "Test", paragraphs });
    const emit = (op: string, data: object) => dispatchSidecarNotification({
      method: "zeppelin.live.event", params: { sessionId: "live", op, data },
    });
    const read = (paragraphs: object[]) => {
      const previous = api.getMockImplementation()!;
      api.mockImplementation(async (method, params) => method === "zeppelin.note.get" ? note(paragraphs) : previous(method, params));
      void queryClient.invalidateQueries();
    };
    editor.dispatch({ changes: { from: 0, insert: "my " } });
    if (path === "read") read([]);
    else emit("NOTE", { note: note([]) });
    await waitFor(() => expect(container.querySelector(".cm-content")).toBeNull());
    if (path === "read") read([cell]);
    else if (path === "NOTE") emit("NOTE", { note: note([cell]) });
    else emit("PARAGRAPH_ADDED", { paragraph: cell, index: 0 });
    await findByText("Recovered local draft", { exact: false });
    await waitFor(() => expect(container.querySelector(".cm-content")).toBeTruthy());
    const current = EditorView.findFromDOM(container.querySelector<HTMLElement>(".cm-content")!)!;
    expect(current.state.doc.toString()).toBe("my original");
    current.dispatch({ changes: { from: 0, insert: "all " } });
    fireEvent.blur(current.contentDOM);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(getByText("Save local"));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({
      text: "all my original", expected: { title: "", text: "original" },
    })));
  } finally { write.mockRestore(); }
});

it("does not open a review when a cell comes back while its save is in flight", async () => {
  const { editor, container, queryByText } = await draftNote();
  const save = Promise.withResolvers<null>();
  api.mockImplementation(async method => method === "zeppelin.paragraph.update" ? save.promise : null);
  const emit = (paragraphs: object[]) => dispatchSidecarNotification({ method: "zeppelin.live.event", params: {
    sessionId: "live", op: "NOTE", data: { note: { id: "n", name: "Test", paragraphs } },
  } });
  editor.dispatch({ changes: { from: 0, insert: "my " } });
  fireEvent.blur(editor.contentDOM);
  await waitFor(() => expect(api.mock.calls.some(([method]) => method === "zeppelin.paragraph.update")).toBe(true));
  emit([]);
  emit([{ id: "a", text: "original" }]);
  await waitFor(() => expect(container.querySelector(".cm-content")?.textContent).toBe("my original"));
  expect(queryByText("Recovered local draft", { exact: false })).toBeNull();
  save.resolve(null);
  await waitFor(() => expect(localStorage.length).toBe(0));
  expect(container.querySelector(".draft-review")).toBeNull();
});

it("closes a review when the server gets the same text and then shows later server edits", async () => {
  const { editor, container, findByText } = await draftNote();
  const remote = (text: string) => dispatchSidecarNotification({ method: "zeppelin.live.event", params: {
    sessionId: "live", op: "NOTE", data: { note: { id: "n", name: "Test", paragraphs: [{ id: "a", text }] } },
  } });
  editor.dispatch({ changes: { from: 0, insert: "my " } });
  remote("theirs");
  await findByText("Server text changed", { exact: false });
  fireEvent.blur(editor.contentDOM);
  remote("my original");
  await waitFor(() => expect(container.querySelector(".draft-review")).toBeNull());
  remote("later");
  await waitFor(() => expect(editor.state.doc.toString()).toBe("later"));
});

it("retries a failed save with the current code without running it", async () => {
  const ui = await draftNote();
  ui.save.mockImplementationOnce(() => { throw new Error("offline"); });
  ui.editor.dispatch({ changes: { from: 0, insert: "first " } });
  fireEvent.blur(ui.editor.contentDOM);
  const retry = await ui.findByText("Retry save");
  ui.editor.dispatch({ changes: { from: 0, insert: "latest " } });
  fireEvent.click(retry);
  await waitFor(() => expect(ui.save).toHaveBeenCalledTimes(2));
  expect(ui.save.mock.lastCall?.[0].text).toBe("latest first original");
  await waitFor(() => expect(ui.queryByText("Retry save")).toBeNull());
  expect(api.mock.calls.some(([method]) => method === "zeppelin.paragraph.run")).toBe(false);
});

/** Zeppelin does the save, but the answer does not come back. */
async function saveWithLostAnswer() {
  const ui = await draftNote();
  const server = { id: "a", text: "original" };
  const original = api.getMockImplementation()!;
  let lost = 1;
  api.mockImplementation(async (method, params) => {
    if (method === "zeppelin.paragraph.get") return { ...server };
    if (method !== "zeppelin.paragraph.update") return original(method, params);
    if (server.text !== params.expected.text) return { saved: false, conflict: { ...server } };
    server.text = params.text;
    if (lost-- > 0) throw new Error("timed out");
    return { saved: true };
  });
  ui.editor.dispatch({ changes: { from: 0, insert: "my " } });
  return { ...ui, server };
}

it("does not ask for a new save when the server has the text of a save without an answer", async () => {
  const { container, editor, server } = await saveWithLostAnswer();
  fireEvent.blur(editor.contentDOM);
  await waitFor(() => expect(messages().at(-1)?.text).toBe("timed out"));
  await waitFor(() => expect(container.querySelector(".draft-review")).toBeNull());
  expect(server.text).toBe("my original");
  expect(localStorage.length).toBe(0);
});

it("does not show the own text of a save without an answer as a change of the server", async () => {
  const { container, editor, server } = await saveWithLostAnswer();
  fireEvent.blur(editor.contentDOM);
  editor.dispatch({ changes: { from: 0, insert: "later " } });
  fireEvent.blur(editor.contentDOM);
  await waitFor(() => expect(server.text).toBe("later my original"));
  await waitFor(() => expect(container.querySelector(".draft-review")).toBeNull());
});

const SAVE_REFUSED = "Insufficient privileges you cannot update this paragraph (HTTP 403)";

async function refusedSave() {
  const ui = await draftNote();
  ui.save.mockImplementation(() => { throw new Error(SAVE_REFUSED); });
  ui.editor.dispatch({ changes: { from: 0, insert: "my " } });
  fireEvent.blur(ui.editor.contentDOM);
  await ui.findByText("Retry save");
  const original = api.getMockImplementation()!;
  const onRead = (read: () => unknown) => api.mockImplementation(async (method, params) =>
    method === "zeppelin.paragraph.get" ? read() : original(method, params));
  return { ...ui, onRead };
}

async function confirmUseServer(ui: Awaited<ReturnType<typeof refusedSave>>) {
  fireEvent.click(ui.getByText("Use server"));
  expect(dialogRequest()).toMatchObject({ title: "Discard the local draft of cell 1?", confirmLabel: "Discard", danger: true });
  const reads = callsOf("zeppelin.paragraph.get");
  resolveDialog(true);
  await waitFor(() => expect(callsOf("zeppelin.paragraph.get")).toBe(reads + 1));
}

function expectDraftKept(ui: Awaited<ReturnType<typeof refusedSave>>, text = "my original") {
  expect(ui.editor.state.doc.toString()).toBe(text);
  expect(ui.getByText("Retry save")).toBeTruthy();
}

it("shows why the server refused a save", async () => {
  const ui = await refusedSave();
  expect(ui.container.querySelector(".draft-review .msg")?.textContent).toBe(`Cell 1 is not saved. ${SAVE_REFUSED}`);
});

it("replaces a refused draft with the current server copy", async () => {
  const ui = await refusedSave();
  ui.onRead(() => ({ id: "a", text: "theirs", title: "Their title" }));
  await confirmUseServer(ui);
  await waitFor(() => expect(ui.editor.state.doc.toString()).toBe("theirs"));
  expect(ui.getByDisplayValue("Their title")).toBeTruthy();
  expect(ui.container.querySelector(".draft-review")).toBeNull();
  expect(localStorage.length).toBe(0);
  expect(ui.save).toHaveBeenCalledOnce();
});

it("keeps a refused draft when the user does not confirm the discard", async () => {
  const ui = await refusedSave();
  const reads = callsOf("zeppelin.paragraph.get");
  fireEvent.click(ui.getByText("Use server"));
  resolveDialog(null);
  await new Promise(resolve => setTimeout(resolve, 0));
  expectDraftKept(ui);
  expect(callsOf("zeppelin.paragraph.get")).toBe(reads);
});

it("keeps a refused draft when the server copy cannot be read", async () => {
  const ui = await refusedSave();
  ui.onRead(() => { throw new Error("read failed"); });
  await confirmUseServer(ui);
  await waitFor(() => expect(messages().at(-1)).toMatchObject({ kind: "error", text: "read failed" }));
  expectDraftKept(ui);
});

it("keeps the text that the user types while the server copy is read", async () => {
  const ui = await refusedSave();
  const read = Promise.withResolvers<unknown>();
  ui.onRead(() => read.promise);
  await confirmUseServer(ui);
  ui.editor.dispatch({ changes: { from: 0, insert: "more " } });
  read.resolve({ id: "a", text: "original" });
  await waitFor(() => expect(messages().at(-1)?.text).toBe("The draft changed. Check it before you discard it."));
  expectDraftKept(ui, "more my original");
});

it("keeps the draft when a review appears while the server copy is read", async () => {
  const ui = await refusedSave();
  const read = Promise.withResolvers<unknown>();
  ui.onRead(() => read.promise);
  await confirmUseServer(ui);
  dispatchSidecarNotification({ method: "zeppelin.live.event", params: {
    sessionId: "live", op: "PARAGRAPH", data: { paragraph: { id: "a", text: "theirs" } },
  } });
  read.resolve({ id: "a", text: "theirs" });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(ui.editor.state.doc.toString()).toBe("my original");
  expect(ui.getByText("Server text changed", { exact: false })).toBeTruthy();
});

async function reconnect() {
  const reads = callsOf("zeppelin.note.get");
  dispatchSidecarNotification({ method: "zeppelin.live.event", params: { sessionId: "live", op: "CLOSED", data: {} } });
  await waitFor(() => expect(callsOf("zeppelin.note.get")).toBe(reads + 1));
  await new Promise(resolve => setTimeout(resolve, 20));
}

it.each(["the dialog is open", "the server copy is read"])("does not send the draft that the user discards when the app reconnects while %s", async moment => {
  const ui = await refusedSave();
  const read = Promise.withResolvers<unknown>();
  ui.onRead(() => read.promise);
  if (moment === "the dialog is open") {
    fireEvent.click(ui.getByText("Use server"));
    await reconnect();
    resolveDialog(true);
  } else {
    await confirmUseServer(ui);
    await reconnect();
  }
  read.resolve({ id: "a", text: "original" });
  await waitFor(() => expect(ui.editor.state.doc.toString()).toBe("original"));
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(ui.save).toHaveBeenCalledOnce();
});

it.each(["the user answers no", "the read fails"])("saves the draft again after a reconnect when %s", async end => {
  const ui = await refusedSave();
  ui.onRead(() => { throw new Error("read failed"); });
  fireEvent.click(ui.getByText("Use server"));
  await reconnect();
  expect(ui.save).toHaveBeenCalledOnce();
  resolveDialog(end === "the read fails" ? true : null);
  await waitFor(() => expect(ui.save).toHaveBeenCalledTimes(2));
  expect(ui.save.mock.lastCall?.[0].text).toBe("my original");
});

it("tells the user when the draft was saved before the discard", async () => {
  const ui = await refusedSave();
  ui.save.mockImplementation(() => {});
  fireEvent.click(ui.getByText("Use server"));
  fireEvent.click(ui.getByText("Retry save"));
  await waitFor(() => expect(ui.queryByText("Retry save")).toBeNull());
  resolveDialog(true);
  await waitFor(() => expect(messages().at(-1)).toMatchObject({
    kind: "info", text: "The draft is already saved on the server. The app did not discard it.",
  }));
  expect(ui.editor.state.doc.toString()).toBe("my original");
});

it("starts one discard for two clicks", async () => {
  const ui = await refusedSave();
  const read = Promise.withResolvers<unknown>();
  ui.onRead(() => read.promise);
  await confirmUseServer(ui);
  fireEvent.click(ui.getByText("Use server"));
  expect(dialogRequest()).toBeNull();
  read.resolve({ id: "a", text: "theirs" });
  await waitFor(() => expect(ui.editor.state.doc.toString()).toBe("theirs"));
});

it("does not discard a draft during a save", async () => {
  const ui = await refusedSave();
  const original = api.getMockImplementation()!;
  api.mockImplementation((method, params) => method === "zeppelin.paragraph.update" ? new Promise(() => {}) : original(method, params));
  const saves = callsOf("zeppelin.paragraph.update");
  fireEvent.click(ui.getByText("Retry save"));
  await waitFor(() => expect(callsOf("zeppelin.paragraph.update")).toBe(saves + 1));
  fireEvent.click(ui.getByText("Use server"));
  expect(messages().at(-1)?.text).toBe("Wait for the current save to finish.");
  expect(dialogRequest()).toBeNull();
  expectDraftKept(ui);
});

it.each(["sync", "live connection"])("saves a draft again one time when the %s brings the note after a lost connection", async path => {
  const ui = await draftNote();
  const event = (op: string, data: unknown) => dispatchSidecarNotification({ method: "zeppelin.live.event", params: { sessionId: "live", op, data } });
  const note = { id: "n", name: "Test", paragraphs: [{ id: "a", text: "original" }] };
  const original = api.getMockImplementation()!;
  const back = path === "sync" ? "zeppelin.note.get" : "zeppelin.live.open";
  api.mockImplementation(async (method, params) => {
    if (method !== back && method !== "zeppelin.paragraph.update") throw new Error("offline");
    return original(method, params);
  });
  ui.save.mockImplementation(() => { throw new Error("offline"); });
  ui.editor.dispatch({ changes: { from: 0, insert: "my " } });
  fireEvent.blur(ui.editor.contentDOM);
  await ui.findByText("Retry save");
  event("CLOSED", {});
  if (path === "live connection") {
    const opened = callsOf("zeppelin.live.open");
    const late = Date.now() + 31_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(late);
    await waitFor(() => expect(callsOf("zeppelin.live.open")).toBe(opened + 1), { timeout: 4000 });
    clock.mockRestore();
    await new Promise(resolve => setTimeout(resolve, 0));
    event("NOTE", { note });
  }
  await waitFor(() => expect(ui.save).toHaveBeenCalledTimes(2));
  event("NOTE", { note });
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(ui.save).toHaveBeenCalledTimes(2);
});

it("keeps the editor and draft when the connection to port 4040 fails", async () => {
  const { editor, save, container } = await draftNote();
  save.mockImplementation(() => { throw new Error("Cannot reach localhost:4040"); });
  editor.dispatch({ changes: { from: 0, insert: "new " } });
  fireEvent.blur(editor.contentDOM);
  await waitFor(() => expect(save).toHaveBeenCalled());
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(container.querySelector(".cm-content") === editor.contentDOM).toBe(true);
  expect(notebookDrafts(connection.id, "n", vi.fn()).recover({ id: "a", text: "original" }).text).toBe("new original");
});

it("archives the previous version after a successful save when enabled", async () => {
  const key = "zeppelin.history:test:n";
  setState("settings", key, true);
  try {
    const { editor, save } = await draftNote();
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: "changed" } });
    fireEvent.blur(editor.contentDOM);
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    await waitFor(async () => expect(await revisions("test:n", "a")).toMatchObject([{ text: "original" }]));
  } finally {
    setState("settings", key, false);
    await clearRevisions("test:n", "a");
  }
});

it("previews the diff and restores only code as a draft without saving to Zeppelin", async () => {
  await archiveRevision("test:n", "a", { title: "Old title", text: "old code", replacedAt: 1 });
  const { editor, container, findByText, getByLabelText, save } = await draftNote();
  fireEvent.click(container.querySelector(".para-menu-btn")!);
  fireEvent.click(await findByText("Local History"));
  await waitFor(() => expect(document.querySelector(".cell-history ins")?.textContent).toContain("Old title"));
  fireEvent.change(getByLabelText("Restore fields"), { target: { value: "code" } });
  expect(document.querySelector(".cell-history ins")?.textContent).toContain("old code");
  fireEvent.click(await findByText("Restore as draft"));
  expect(editor.state.doc.toString()).toBe("old code");
  expect(container.querySelector<HTMLInputElement>(".para-title")?.value).toBe("");
  expect(container.querySelector(".draft-review")).toBeTruthy();
  expect(save).not.toHaveBeenCalled();
  await clearRevisions("test:n", "a");
});

it("checks the latest server copy before replacing it with a recovered draft", async () => {
  const drafts = notebookDrafts(connection.id, "n", vi.fn());
  drafts.edit({ id: "a", text: "original" }, { text: "mine" });
  drafts.flush();
  const { getByText, save, container } = await draftNote();
  api.mockResolvedValueOnce({ id: "a", text: "new remote" });
  fireEvent.click(getByText("Save local"));
  await Promise.resolve();
  await Promise.resolve();
  expect(save).not.toHaveBeenCalled();
  expect(container.querySelector(".draft-review")?.textContent).toContain("new remote");
});

it.each(["visibilitychange", "central-data:flush-drafts"])("writes the last keystroke to draft storage on %s", async event => {
  const { editor } = await draftNote();
  editor.dispatch({ changes: { from: 0, insert: "new " } });
  (event === "visibilitychange" ? document : window).dispatchEvent(new Event(event));
  expect(notebookDrafts(connection.id, "n", vi.fn()).recover({ id: "a", text: "original" }).text).toBe("new original");
});

it("sends the latest editor text when a title save runs before the text timer", async () => {
  const { container, editor, save } = await draftNote();
  const title = container.querySelector(".para-title")!;
  fireEvent.input(title, { target: { value: "current" } });
  editor.dispatch({ changes: { from: 0, insert: "new " } });
  fireEvent.blur(title);
  await waitFor(() => expect(save).toHaveBeenCalled());
  expect(save.mock.calls[0][0]).toMatchObject({
    title: "current", text: "new original", expected: { title: "", text: "original" },
  });
});

it("saves a title that the user typed just before the close at once, without a delayed write from the closed tab", async () => {
  const { container, save, unmount } = await draftNote();
  vi.useFakeTimers();
  try {
    fireEvent.input(container.querySelector(".para-title")!, { target: { value: "work" } });
    unmount();
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: "work", text: "original" }));
    expect(localStorage.length).toBe(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(save).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});

it("restores an interrupted draft but does not upload it until Save local", async () => {
  const drafts = notebookDrafts(connection.id, "n", vi.fn());
  drafts.edit({ id: "a", text: "original" }, { text: "draft", title: "Work" });
  drafts.flush();
  const { editor, getByText, save } = await draftNote();
  expect(editor.state.doc.toString()).toBe("draft");
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(getByText("Save local"));
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ title: "Work", text: "draft" })));
  await waitFor(() => expect(localStorage.length).toBe(0));
});

it.each(["PARAGRAPH_REMOVED", "NOTE"])("keeps pending text accessible after a remote removal via %s", async op => {
  const { editor, container, save, unmount } = await draftNote();
  editor.dispatch({ changes: { from: 0, insert: "unsaved " } });
  dispatchSidecarNotification({ method: "zeppelin.live.event", params: {
    sessionId: "live", op, data: op === "NOTE" ? { note: { id: "n", name: "Test", paragraphs: [] } } : { id: "a" },
  } });
  expect(container.querySelector(".pblock")).toBeNull();
  expect(container.querySelector(".draft-review")?.textContent).toContain("unsaved original");
  unmount();
  api.mockImplementation(async method => method === "zeppelin.note.get" ? { id: "n", name: "Test", paragraphs: [] } : null);
  const reopened = render(() => <ZeppelinView conn={connection} noteId="n" tabKey="test:n" />);
  await reopened.findByText("Discard draft");
  expect(reopened.getByText("unsaved original")).toBeTruthy();
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(reopened.getByText("Discard draft"));
  resolveDialog(null);
  await Promise.resolve();
  expect(reopened.getByText("unsaved original")).toBeTruthy();
  fireEvent.click(reopened.getByText("Discard draft"));
  resolveDialog(true);
  await waitFor(() => expect(reopened.queryByText("unsaved original")).toBeNull());
  expect(localStorage.length).toBe(0);
});

it("keeps an ordinary save as a draft when the server reports a conflict", async () => {
  const ui = await draftNote();
  api.mockResolvedValueOnce({ saved: false, conflict: { id: "a", text: "remote" } });
  ui.editor.dispatch({ changes: { from: 0, insert: "my " } });
  fireEvent.blur(ui.editor.contentDOM);
  await ui.findByText("Save local");
  expect(api).toHaveBeenCalledWith("zeppelin.paragraph.update", expect.objectContaining({
    expected: { title: "", text: "original" }, text: "my original",
  }), connection.id);
  expect(ui.container.querySelector(".draft-review ins")?.textContent).toBe("+ my original");
  expect(ui.container.querySelector(".draft-review del")?.textContent).toBe("- remote");
  expect(notebookDrafts(connection.id, "n", vi.fn()).recover({ id: "a" }).text).toBe("my original");
});

it("shows the title and the code difference when edits of the same line cannot be combined", async () => {
  const drafts = notebookDrafts(connection.id, "n", vi.fn());
  drafts.edit({ id: "a", text: "first\nlast" }, { text: "first\nmine" });
  drafts.flush();
  const ui = await draftNote();
  dispatchSidecarNotification({ method: "zeppelin.live.event", params: {
    sessionId: "live", op: "PARAGRAPH", data: { paragraph: { id: "a", title: "New", text: "first\ntheirs" } },
  } });
  const review = ui.container.querySelector<HTMLDetailsElement>(".draft-review details")!;
  expect(review.open).toBe(false);
  fireEvent.click(ui.getByText("Combine edits"));
  await waitFor(() => expect(review.open).toBe(true));
  const lines = (tag: string) => [...review.querySelectorAll(tag)].map(line => line.textContent);
  expect(lines("del")).toEqual(["- Title: New", "- theirs"]);
  expect(lines("ins")).toEqual(["+ Title: ", "+ mine"]);
});

it.each([true, false])("reviews a merge after restart and checks for new edits: changed %s", async changed => {
  const drafts = notebookDrafts(connection.id, "n", vi.fn());
  drafts.edit({ id: "a", text: "first\nlast" }, { text: "mine\nlast" });
  drafts.flush();
  const ui = await draftNote();
  const remote = (text: string) => dispatchSidecarNotification({ method: "zeppelin.live.event", params: {
    sessionId: "live", op: "PARAGRAPH", data: { paragraph: { id: "a", text } },
  } });
  remote("first\ntheirs");
  fireEvent.click(ui.getByText("Combine edits"));
  await waitFor(() => expect(dialogRequest()?.edits?.[1].after).toBe("mine\ntheirs"));
  if (changed) remote("first\nnewer");
  resolveDialog(true);
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(ui.editor.state.doc.toString()).toBe(changed ? "mine\nlast" : "mine\ntheirs");
  expect(ui.save).not.toHaveBeenCalled();
});

it("restores a deleted cell only on request and retains the backup", async () => {
  const ui = await draftNote();
  ui.editor.dispatch({ changes: { from: 0, insert: "my " } });
  dispatchSidecarNotification({ method: "zeppelin.live.event", params: {
    sessionId: "live", op: "PARAGRAPH_REMOVED", data: { id: "a" },
  } });
  api.mockImplementation(async method => method === "zeppelin.paragraph.add" ? "new" :
    { id: "n", name: "Test", paragraphs: [{ id: "new", text: "my original" }] });
  fireEvent.click(ui.getByText("Restore as new cell"));
  resolveDialog(true);
  await waitFor(() => expect(api).toHaveBeenCalledWith("zeppelin.paragraph.add",
    expect.objectContaining({ text: "my original" }), connection.id));
  expect(ui.getByText("Discard draft")).toBeTruthy();
});

it("holds a remote conflict before debounce and lets the user keep the server copy", async () => {
  const { editor, getByText, save, container } = await draftNote();
  editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: "mine" } });
  dispatchSidecarNotification({ method: "zeppelin.live.event", params: {
    sessionId: "live", op: "PARAGRAPH", data: { paragraph: { id: "a", text: "theirs", title: "New" } },
  } });
  expect(editor.state.doc.toString()).toBe("mine");
  expect(container.querySelector(".draft-review")?.textContent).toContain("theirs");
  fireEvent.click(getByText("Use server"));
  expect(editor.state.doc.toString()).toBe("theirs");
  expect(container.querySelector(".draft-review")).toBeNull();
  expect(save).not.toHaveBeenCalled();
});

it("recovers a short run missed before the first fallback poll and keeps unsaved code", async () => {
  const { editor, container } = await draftNote();
  const cell = { id: "a", status: "FINISHED", text: "original" };
  const note = { id: "n", name: "Test", paragraphs: [cell] };
  const emit = (op: string) => dispatchSidecarNotification({ method: "zeppelin.live.event", params: {
    sessionId: "live", op, data: { note },
  } });
  emit("NOTE");
  editor.dispatch({ changes: { from: 0, insert: "my " } });
  api.mockImplementation(async method => {
    if (method === "zeppelin.note.jobs") return { isRunning: false, paragraphs: [cell] };
    if (method === "zeppelin.note.get") return { ...note, paragraphs: [{ ...cell, results: {
      code: "SUCCESS", msg: [{ type: "TEXT", data: "offline result" }],
    } }] };
  });
  emit("CLOSED");
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(container.textContent).toContain("offline result");
  expect(editor.state.doc.toString()).toBe("my original");
});

it("tells one time that the server refuses the address of the live connection", async () => {
  await draftNote();
  const refuse = () => dispatchSidecarNotification({ method: "zeppelin.live.event", params: {
    sessionId: "live", op: "CLOSED", data: { reason: "closed", refusedOrigin: "http://10.0.0.5:8080" },
  } });
  const told = () => messages().filter(m => m.text.includes("http://10.0.0.5:8080"));
  refuse();
  expect(told()).toHaveLength(1);
  expect(told()[0].text).toContain("zeppelin.server.allowed.origins");
  cleanup();
  await draftNote();
  refuse();
  expect(told()).toHaveLength(1);
});

it.each([["tries again", {}, 2], ["does not try again", { refusedOrigin: "http://10.0.0.6:8080" }, 1]])(
  "%s to open the live connection after a close with %o", async (_name, data, opens) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await draftNote();
      dispatchSidecarNotification({ method: "zeppelin.live.event", params: { sessionId: "live", op: "CLOSED", data } });
      await vi.advanceTimersByTimeAsync(40_000);
      expect(api.mock.calls.filter(([method]) => method === "zeppelin.live.open")).toHaveLength(opens);
    } finally { vi.useRealTimers(); }
  });

it.each(["missed run", "failed fetch", "first poll"])("recovers a finished result after a %s during REST polling", async scenario => {
  let tick!: () => void;
  const original = globalThis.setInterval;
  const interval = vi.spyOn(globalThis, "setInterval").mockImplementation((fn, delay, ...args) => {
    if (delay === 3000) tick = fn as () => void;
    return original(fn, delay, ...args);
  });
  let stamp = scenario === "first poll" ? "2026-01-01T01:00:00Z" : "first";
  let requests = 0;
  const cell = { id: "a", text: "1", status: scenario === "failed fetch" ? "RUNNING" : "FINISHED",
    dateFinished: scenario === "first poll" ? "2026-01-01T00:00:00Z" : null };
  api.mockImplementation(async method => {
    if (method === "zeppelin.note.get") return { id: "n", name: "Test", paragraphs: [cell] };
    if (method === "zeppelin.note.jobs") return { isRunning: false, paragraphs: [{ id: "a", status: "FINISHED", finished: stamp }] };
    if (method === "zeppelin.paragraph.get") {
      requests++;
      if (scenario === "failed fetch" && requests === 1) throw new Error("temporarily offline");
      return { ...cell, status: "FINISHED", results: { code: "SUCCESS", msg: [{ type: "TEXT", data: "new output" }] } };
    }
    return null;
  });
  try {
    const { container } = render(() => <ZeppelinView conn={connection} noteId="n" tabKey="test:n" />);
    await waitFor(() => expect(container.querySelector(".pg-glyph")).toBeTruthy());
    const poll = async () => { tick(); await new Promise(resolve => setTimeout(resolve, 0)); };
    await poll();
    if (scenario === "missed run") stamp = "second";
    await poll();
    expect(container.textContent).toContain("new output");
    await poll();
    expect(requests).toBe(scenario === "failed fetch" ? 2 : 1);
  } finally {
    interval.mockRestore();
  }
});

it.each(["stop", "remote edit", "added cell"])("cancels Run all after %s during a pending save", async reason => {
  setState({ activeTab: "test:n" });
  const { editor } = await draftNote();
  const { getByTitle } = render(() => <>{headerActions()}</>);
  const saved = Promise.withResolvers<void>();
  const run = vi.fn();
  api.mockImplementation(async method => {
    if (method === "zeppelin.paragraph.update") return saved.promise;
    if (method === "zeppelin.note.runAll") run();
    if (method === "zeppelin.note.jobs") return { isRunning: false, paragraphs: [] };
    if (method === "zeppelin.note.get") return { id: "n", name: "Test", paragraphs: [{ id: "a", text: "new original" }] };
  });
  const added = { id: "b", text: "original", status: "READY" };
  const live = (op: string, text: string) => dispatchSidecarNotification({ method: "zeppelin.live.event",
    params: { sessionId: "live", op, data: { paragraph: { ...added, text }, index: 1 } } });
  if (reason === "remote edit") live("PARAGRAPH_ADDED", added.text);
  editor.dispatch({ changes: { from: 0, insert: "new " } });
  fireEvent.click(getByTitle("Run all"));
  await waitFor(() => expect(api.mock.calls.some(([method]) => method === "zeppelin.paragraph.update")).toBe(true));
  if (reason === "stop") fireEvent.click(getByTitle("Stop all"));
  else live(reason === "remote edit" ? "PARAGRAPH" : "PARAGRAPH_ADDED", "unexpected");
  saved.resolve();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(run).not.toHaveBeenCalled();
});

it.each(["Cancel", "Stop all"])("orders %s after a pending individual cell submission", async action => {
  setState({ activeTab: "test:n" });
  const { container } = await draftNote();
  const header = render(() => <>{headerActions()}</>);
  const pending = Promise.withResolvers<void>();
  const stop = vi.fn();
  api.mockImplementation(async method => {
    if (method === "zeppelin.paragraph.run") return pending.promise;
    if (method === "zeppelin.paragraph.cancel" || method === "zeppelin.note.stopAll") stop(method);
    if (method === "zeppelin.note.get") return { id: "n", name: "Test", paragraphs: [] };
  });
  const glyph = container.querySelector(".pg-glyph")!;
  fireEvent.click(glyph);
  await waitFor(() => expect(glyph.getAttribute("title")).toBe("Cancel"));
  const button = action === "Cancel" ? glyph : header.getByTitle(action);
  fireEvent.click(button);
  fireEvent.click(button);
  await Promise.resolve();
  expect(stop).not.toHaveBeenCalled();
  pending.resolve();
  await waitFor(() => expect(stop).toHaveBeenCalledExactlyOnceWith(
    action === "Cancel" ? "zeppelin.paragraph.cancel" : "zeppelin.note.stopAll"));
});

it("orders Stop all after an in-flight Run all request", async () => {
  setState({ activeTab: "test:n" });
  await draftNote();
  const { getByTitle } = render(() => <>{headerActions()}</>);
  const pending = Promise.withResolvers<void>();
  const stop = vi.fn();
  api.mockImplementation(async method => {
    if (method === "zeppelin.note.runAll") return pending.promise;
    if (method === "zeppelin.note.stopAll") stop();
    if (method === "zeppelin.note.get") return { id: "n", name: "Test", paragraphs: [] };
  });
  fireEvent.click(getByTitle("Run all"));
  await waitFor(() => expect(api.mock.calls.some(([m]) => m === "zeppelin.note.runAll")).toBe(true));
  fireEvent.click(getByTitle("Stop all"));
  expect(stop).not.toHaveBeenCalled();
  pending.resolve();
  await waitFor(() => expect(stop).toHaveBeenCalledOnce());
});

it("keeps Run all locked until the server confirms the execution state", async () => {
  const jobs = Promise.withResolvers<unknown>();
  const run = vi.fn();
  api.mockImplementation(async method => {
    if (method === "zeppelin.note.get") return { id: "n", name: "Test", paragraphs: [{ id: "a", text: "1" }] };
    if (method === "zeppelin.note.runAll") run();
    if (method === "zeppelin.note.jobs") return jobs.promise;
    return null;
  });
  setState({ activeTab: "test:n" });
  const { container } = render(() => <><ZeppelinView conn={connection} noteId="n" tabKey="test:n" />{headerActions()}</>);
  await waitFor(() => expect(container.querySelector(".pg-glyph")).toBeTruthy());
  const button = container.querySelector(".run-all")!;
  fireEvent.click(button);
  await waitFor(() => expect(api.mock.calls.some(([method]) => method === "zeppelin.note.jobs")).toBe(true));
  fireEvent.click(button);
  jobs.resolve({ isRunning: true, paragraphs: [{ id: "a", status: "RUNNING" }] });
  await waitFor(() => expect(container.querySelector(".pg-glyph")?.getAttribute("title")).toBe("Cancel"));
  expect(run).toHaveBeenCalledOnce();
});

it("does not run an older version when the editor changes during save", async () => {
  const { editor, container } = await draftNote();
  const saved = Promise.withResolvers<void>();
  const run = vi.fn();
  api.mockImplementation(async method => {
    if (method === "zeppelin.paragraph.update") return saved.promise;
    if (method === "zeppelin.paragraph.run") run();
  });
  editor.dispatch({ changes: { from: 0, insert: "first " } });
  fireEvent.click(container.querySelector(".pg-glyph")!);
  await waitFor(() => expect(api.mock.calls.some(([m]) => m === "zeppelin.paragraph.update")).toBe(true));
  editor.dispatch({ changes: { from: 0, insert: "second " } });
  saved.resolve();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(run).not.toHaveBeenCalled();
});

it.each([true, false])("checks the server copy before a join deletes the second cell (changed: %s)", async changed => {
  const { container } = await queueNote();
  const original = api.getMockImplementation()!;
  const remove = vi.fn();
  const refreshed = Promise.withResolvers<void>();
  api.mockImplementation(async (method, params) => {
    if (method === "zeppelin.paragraph.get") return params.paragraphId === "a"
      ? { id: "a", text: "a\nb" } : { id: "b", text: changed ? "new server text" : "b" };
    if (method === "zeppelin.paragraph.delete") remove(params.paragraphId);
    if (method === "zeppelin.note.get") {
      refreshed.resolve();
      return original(method, params);
    }
  });
  fireEvent.keyDown(container.querySelector(".zeppelin-view")!, { key: "m", shiftKey: true, metaKey: true });
  await refreshed.promise;
  if (changed) expect(remove).not.toHaveBeenCalled();
  else expect(remove).toHaveBeenCalledExactlyOnceWith("b");
});

it("saves edits to the first cell after the join write and keeps both cells", async () => {
  const { container } = await queueNote();
  await waitFor(() => expect(container.querySelectorAll(".cm-content")).toHaveLength(4));
  const gate = Promise.withResolvers<void>();
  const writes: string[] = [];
  const original = api.getMockImplementation()!;
  api.mockImplementation(async (method, params) => {
    if (method === "zeppelin.paragraph.update") {
      writes.push(params.text);
      if (writes.length === 1) await gate.promise;
    }
    if (method === "zeppelin.note.get") return original(method, params);
  });
  fireEvent.keyDown(container.querySelector(".zeppelin-view")!, { key: "M", shiftKey: true, metaKey: true });
  await waitFor(() => expect(writes).toEqual(["a\nb"]));
  const editor = EditorView.findFromDOM(container.querySelector<HTMLElement>(".cm-content")!)!;
  editor.focus();
  editor.dispatch({ changes: { from: 0, insert: "new " } });
  editor.contentDOM.blur();
  const inFlight = writes.length;
  gate.resolve();
  expect(inFlight).toBe(1);
  await waitFor(() => expect(writes).toEqual(["a\nb", "new a\nb"]));
  await waitFor(() => expect(api.mock.calls.filter(([m]) => m === "zeppelin.note.get").length).toBeGreaterThan(1));
  expect(api.mock.calls.some(([m]) => m === "zeppelin.paragraph.delete")).toBe(false);
});

it("does not delete a cell edited during a join", async () => {
  const { container } = await queueNote();
  await waitFor(() => expect(container.querySelectorAll(".cm-content")).toHaveLength(4));
  const saved = Promise.withResolvers<void>();
  const remove = vi.fn();
  const original = api.getMockImplementation()!;
  api.mockImplementation(async method => {
    if (method === "zeppelin.paragraph.update") return saved.promise;
    if (method === "zeppelin.paragraph.delete") remove();
    if (method === "zeppelin.note.get") return original(method);
  });
  fireEvent.keyDown(container.querySelector(".zeppelin-view")!, { key: "M", shiftKey: true, metaKey: true });
  await waitFor(() => expect(api.mock.calls.some(([m]) => m === "zeppelin.paragraph.update")).toBe(true));
  const editor = EditorView.findFromDOM(container.querySelectorAll<HTMLElement>(".cm-content")[1])!;
  editor.dispatch({ changes: { from: 0, insert: "keep " } });
  saved.resolve();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(remove).not.toHaveBeenCalled();
});

it("runs a READY cell only once while its save is pending", async () => {
  const save = Promise.withResolvers<void>();
  const run = vi.fn();
  api.mockImplementation(async method => {
    if (method === "zeppelin.note.get") return { id: "n", name: "Test", paragraphs: [{ id: "a", status: "READY", text: "1" }] };
    if (method === "zeppelin.paragraph.update") return save.promise;
    if (method === "zeppelin.paragraph.run") run();
    return null;
  });
  const { container } = render(() => <ZeppelinView conn={connection} noteId="n" tabKey="test:n" />);
  await waitFor(() => expect(container.querySelector(".cm-content")).toBeTruthy());
  const view = EditorView.findFromDOM(container.querySelector(".cm-content")!)!;
  view.dispatch({ changes: { from: 0, insert: "2 + " } });
  const button = container.querySelector(".pg-glyph")!;
  expect(button.getAttribute("title")).toBe("Run cell");
  fireEvent.click(button);
  fireEvent.click(button);
  await waitFor(() => expect(api.mock.calls.some(([method]) => method === "zeppelin.paragraph.update")).toBe(true));
  expect(run).not.toHaveBeenCalled();
  save.resolve();
  await waitFor(() => expect(run).toHaveBeenCalledOnce());
  expect(button.getAttribute("title")).toBe("Cancel");
});

it("does not run a cell when Shift+Enter is typed in a panel field", async () => {
  setState({ activeTab: "test:n" });
  const { runs, findByLabelText, getByText } = await queueNote();
  const { getByTitle } = render(() => <>{headerActions()}</>);
  fireEvent.click(getByTitle("More"));
  fireEvent.click(getByText("Run History"));
  fireEvent.keyDown(await findByLabelText("Filter by cell number"), { key: "Enter", shiftKey: true });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(runs).toEqual([]);
});

it("runs the selected block with Command+Enter", async () => {
  const { runs, container } = await queueNote();
  fireEvent.keyDown(container.querySelector(".pblock.selected")!, { key: "Enter", metaKey: true });
  await waitFor(() => expect(runs).toEqual(["a"]));
});

it("selects the next cell after a delete", async () => {
  const { container, getByText } = await queueNote();
  fireEvent.click(container.querySelectorAll(".para-menu-btn")[0]);
  fireEvent.click(getByText("Delete…"));
  api.mockImplementation(async method => method === "zeppelin.note.get"
    ? { id: "n", name: "Test", paragraphs: ["b", "c", "d"].map(id => ({ id, text: id })) } : null);
  resolveDialog(true);
  await waitFor(() => expect(container.querySelectorAll(".pblock")).toHaveLength(3));
  expect(container.querySelectorAll(".pblock")[0].classList.contains("selected")).toBe(true);
});

it.each([true, false])("discards the draft of a deleted cell only after the server confirms (success: %s)", async success => {
  const { editor, container, getByText, queryByText } = await draftNote();
  const drafts = () => Object.keys(localStorage).filter(key => key.startsWith("zeppelin.draft:"));
  api.mockImplementation(async method => {
    if (method === "zeppelin.paragraph.delete") { if (!success) throw new Error("delete refused"); return null; }
    if (method === "zeppelin.paragraph.update") throw new Error("offline");
    if (method === "zeppelin.note.get") return { id: "n", name: "Test", paragraphs: success ? [] : [{ id: "a", text: "original" }] };
    return null;
  });
  editor.dispatch({ changes: { from: 0, insert: "new " } });
  await waitFor(() => expect(drafts()).toHaveLength(1));
  fireEvent.click(container.querySelector(".para-menu-btn")!);
  fireEvent.click(getByText("Delete…"));
  resolveDialog(true);
  if (success) {
    await waitFor(() => expect(drafts()).toEqual([]));
    expect(queryByText(/Cell no longer in this note/)).toBeNull();
  } else {
    await waitFor(() => expect(messages().some(m => m.text.includes("delete refused"))).toBe(true));
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(container.querySelector(".cm-content")?.textContent).toContain("new original");
    expect(drafts()).toHaveLength(1);
  }
});

it("scrolls only when the selected cell is outside the view", async () => {
  const { container } = await queueNote();
  const scroller = container.querySelector<HTMLElement>(".pg-scroll")!;
  Object.defineProperty(scroller, "clientHeight", { value: 600 });
  const blocks = container.querySelectorAll<HTMLElement>(".pblock");
  blocks.forEach((block, i) => {
    Object.defineProperty(block, "offsetTop", { value: i * 250 });
    Object.defineProperty(block, "offsetHeight", { value: 200 });
  });
  blocks[0].focus();
  fireEvent.keyDown(blocks[0], { key: "ArrowDown" });
  expect(scroller.scrollTop).toBe(0);
  fireEvent.keyDown(blocks[1], { key: "ArrowDown" });
  expect(scroller.scrollTop).toBeGreaterThan(0);
});

it("reports why Run all did not start", async () => {
  setState({ activeTab: "test:n" });
  const { editor } = await draftNote();
  const { getByTitle } = render(() => <>{headerActions()}</>);
  api.mockImplementation(async method => {
    if (method === "zeppelin.paragraph.update") throw new Error("offline");
    return null;
  });
  editor.dispatch({ changes: { from: 0, insert: "new " } });
  fireEvent.click(getByTitle("Run all"));
  await waitFor(() => expect(messages().some(m => m.text.includes("Run all did not start"))).toBe(true));
});

it("shows the title or the first code line of a collapsed cell", async () => {
  const config = { editorHide: true, tableHide: true };
  api.mockImplementation(async method => method === "zeppelin.note.get" ? { id: "n", name: "Test", paragraphs: [
    { id: "a", title: "Load orders", text: "%spark\nval a = 1", config }, { id: "b", text: "%pyspark\ndf.show()", config },
  ] } : null);
  const { container } = render(() => <ZeppelinView conn={connection} noteId="n" tabKey="test:n" />);
  await waitFor(() => expect(container.querySelectorAll(".pg-collapsed")).toHaveLength(2));
  const titles = [...container.querySelectorAll(".pg-collapsed .pg-preview")].map(title => title.textContent);
  expect(titles).toEqual(["Load orders", "df.show()"]);
});

it("reserves the output height until the output of the finished run arrives", async () => {
  const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(200);
  try {
    const cell = { id: "a", text: "a" };
    const output = { results: { msg: [{ type: "TEXT", data: "old output" }] } };
    api.mockImplementation(async method => {
      if (method === "zeppelin.note.get") return { id: "n", name: "Test", paragraphs: [{ ...cell, ...output, status: "FINISHED" }] };
      if (method === "zeppelin.live.open") return { sessionId: "height" };
      return null;
    });
    const { container, findByText } = render(() => <ZeppelinView conn={connection} noteId="n" tabKey="test:n" />);
    await findByText("old output");
    await waitFor(() => expect(api.mock.calls.some(([method]) => method === "zeppelin.live.open")).toBe(true));
    await new Promise(resolve => setTimeout(resolve, 0));
    const send = (change: object) => dispatchSidecarNotification({ method: "zeppelin.live.event", params: {
      sessionId: "height", op: "PARAGRAPH", data: { paragraph: { ...cell, ...change } },
    } });
    const reserved = () => container.querySelector<HTMLElement>(".result-pending")?.style.minHeight;
    send({ status: "RUNNING", results: null });
    expect(reserved()).toBe("200px");
    send({ status: "FINISHED", results: null });
    expect(reserved()).toBe("200px");
    send({ status: "FINISHED", results: null, dateFinished: "Dec 3, 2026, 2:32:24 PM" });
    expect(reserved()).toBeUndefined();
  } finally { height.mockRestore(); }
});

const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const callsOf = (name: string) => api.mock.calls.filter(([method]) => method === name).length;

function emitCell(op: string, cell: object) {
  const data = op === "NOTE" ? { note: { id: "n", name: "Test", paragraphs: [cell] } } : { paragraph: cell };
  dispatchSidecarNotification({ method: "zeppelin.live.event", params: { sessionId: "live", op, data } });
}

async function savedNote(serverText: () => string) {
  const ui = await draftNote();
  const original = api.getMockImplementation()!;
  api.mockImplementation(async (method, params) =>
    method === "zeppelin.paragraph.get" ? { id: "a", text: serverText() } : original(method, params));
  ui.editor.dispatch({ changes: { from: 0, insert: "new " } });
  fireEvent.blur(ui.editor.contentDOM);
  await waitFor(() => expect(ui.save).toHaveBeenCalledOnce());
  await settle();
  return ui;
}

const lateCell = { id: "a", text: "original", status: "FINISHED",
  results: { code: "SUCCESS", msg: [{ type: "TEXT", data: "late output" }] } };

it.each(["PARAGRAPH", "NOTE"])("keeps the saved text when a late %s event has the text from before the save", async op => {
  const ui = await savedNote(() => "new original");
  emitCell(op, lateCell);
  emitCell(op, lateCell);
  expect(ui.editor.state.doc.toString()).toBe("new original");
  expect(ui.container.textContent).toContain("late output");
  await settle();
  expect(ui.editor.state.doc.toString()).toBe("new original");
  expect(callsOf("zeppelin.paragraph.get")).toBe(1);
});

it.each(["PARAGRAPH", "NOTE"])("opens no review for newer typing when a late %s event has the text from before the save", async op => {
  const ui = await savedNote(() => "new original");
  ui.editor.dispatch({ changes: { from: 0, insert: "very " } });
  emitCell(op, lateCell);
  await settle();
  expect(ui.container.querySelector(".draft-review")).toBeNull();
  expect(ui.editor.state.doc.toString()).toBe("very new original");
});

it.each([false, true])("takes the old text when another user really put it back (local draft: %s)", async typed => {
  const ui = await savedNote(() => "original");
  if (typed) ui.editor.dispatch({ changes: { from: 0, insert: "very " } });
  emitCell("PARAGRAPH", lateCell);
  await settle();
  expect(ui.editor.state.doc.toString()).toBe(typed ? "very new original" : "original");
  expect(!!ui.container.querySelector(".draft-review")).toBe(typed);
  expect(ui.container.textContent).toContain("late output");
});

it("does not replace a newer live text with the answer of an older check", async () => {
  const ui = await savedNote(() => "original");
  const check = Promise.withResolvers<unknown>();
  api.mockImplementation(async method => method === "zeppelin.paragraph.get" ? check.promise : null);
  emitCell("PARAGRAPH", lateCell);
  emitCell("PARAGRAPH", { ...lateCell, text: "theirs" });
  check.resolve({ id: "a", text: "original" });
  await settle();
  expect(ui.editor.state.doc.toString()).toBe("theirs");
});

const openView = () => render(() => <ZeppelinView conn={connection} noteId="n" tabKey="test:n" />);

/** The next reads of the note wait until the test answers them. */
function holdReads() {
  const reads: PromiseWithResolvers<unknown>[] = [];
  const original = api.getMockImplementation()!;
  api.mockImplementation((method, params) => {
    if (method !== "zeppelin.note.get") return original(method, params);
    reads.push(Promise.withResolvers<unknown>());
    return reads.at(-1)!.promise;
  });
  return reads;
}

const noteWith = (text: string) => ({ id: "n", name: "Test", paragraphs: [{ id: "a", text }] });

it("shows the cached note at once on reopen when the view changed nothing", async () => {
  const ui = await draftNote();
  await settle();
  ui.unmount();
  holdReads();
  expect(openView().container.querySelector(".pblock")).toBeTruthy();
});

it.each(["text", "config"])("does not show the old cached note on reopen after a %s change", async change => {
  const ui = await draftNote();
  await settle();
  if (change === "text") {
    ui.editor.dispatch({ changes: { from: 0, insert: "new " } });
    fireEvent.blur(ui.editor.contentDOM);
  } else {
    fireEvent.click(ui.container.querySelector(".para-menu-btn")!);
    fireEvent.click(ui.getByText("Width"));
    fireEvent.click(ui.getByText("1/2"));
  }
  await waitFor(() => expect(callsOf(change === "text" ? "zeppelin.paragraph.update" : "zeppelin.paragraph.config")).toBe(1));
  await settle();
  ui.unmount();
  const reads = holdReads();
  const reopened = openView();
  expect(reopened.container.querySelector(".pblock")).toBeNull();
  reads.at(-1)!.resolve(noteWith("new original"));
  await waitFor(() => expect(reopened.container.querySelector(".cm-content")?.textContent).toBe("new original"));
});

it("does not cache an old copy from a read that is still running at close", async () => {
  const ui = await savedNote(() => "new original");
  const reads = holdReads();
  void queryClient.invalidateQueries({ queryKey: [connection.id] });
  await waitFor(() => expect(reads).toHaveLength(1));
  ui.unmount();
  reads[0].resolve(noteWith("original"));
  await settle();
  expect(openView().container.querySelector(".pblock")).toBeNull();
});

it("reads the note again in a second open view after the first view changed it", async () => {
  const first = await draftNote();
  const second = render(() => <ZeppelinView conn={connection} noteId="n" tabKey="other:n" />);
  await waitFor(() => expect(second.container.querySelector(".cm-content")).toBeTruthy());
  first.editor.dispatch({ changes: { from: 0, insert: "new " } });
  fireEvent.blur(first.editor.contentDOM);
  await waitFor(() => expect(first.save).toHaveBeenCalledOnce());
  await settle();
  const reads = holdReads();
  first.unmount();
  await waitFor(() => expect(reads).toHaveLength(1));
  reads[0].resolve(noteWith("new original"));
  await waitFor(() => expect(second.container.querySelector(".cm-content")?.textContent).toBe("new original"));
});

it.each(["after the first read", "during the first read", "before a late event"])(
  "closes the recovered review when the save of the closed tab ends %s", async moment => {
    const ui = await draftNote();
    await settle();
    const saved = Promise.withResolvers<null>();
    let serverText = "original";
    api.mockImplementation(async method => {
      if (method === "zeppelin.paragraph.update") return saved.promise;
      if (method === "zeppelin.paragraph.get") return { id: "a", text: serverText };
      if (method === "zeppelin.live.open") return { sessionId: "live" };
      return null;
    });
    ui.editor.dispatch({ changes: { from: 0, insert: "new " } });
    ui.unmount();
    const reads = holdReads();
    const reopened = openView();
    await settle();
    const opening = [...reads];
    const answerOldText = () => opening.forEach(read => read.resolve(noteWith("original")));
    if (moment !== "during the first read") {
      answerOldText();
      await reopened.findByText(/Recovered local draft/);
      await settle();
    }
    serverText = "new original";
    saved.resolve(null);
    answerOldText();
    await waitFor(() => expect(reads.length).toBeGreaterThan(opening.length));
    if (moment === "before a late event") emitCell("PARAGRAPH", lateCell);
    reads.at(-1)!.resolve(noteWith("new original"));
    await waitFor(() => expect(reopened.container.querySelector(".cm-content")?.textContent).toBe("new original"));
    await waitFor(() => expect(reopened.container.querySelector(".draft-review")).toBeNull());
    expect(localStorage.length).toBe(0);
  });

it("keeps the newest server copy in a review when the answer of an older check comes later", async () => {
  const ui = await draftNote();
  await settle();
  ui.editor.dispatch({ changes: { from: 0, insert: "new " } });
  emitCell("PARAGRAPH", { id: "a", text: "first remote" });
  await ui.findByText("- first remote");
  const reads = holdReads();
  const original = api.getMockImplementation()!;
  const check = Promise.withResolvers<unknown>();
  api.mockImplementation((method, params) =>
    method === "zeppelin.paragraph.get" ? check.promise : original(method, params));
  void queryClient.invalidateQueries({ queryKey: [connection.id] });
  await waitFor(() => expect(reads).toHaveLength(1));
  emitCell("PARAGRAPH", { id: "a", text: "first remote" });
  reads[0].resolve(noteWith("original"));
  await waitFor(() => expect(callsOf("zeppelin.paragraph.get")).toBe(1));
  emitCell("PARAGRAPH", { id: "a", text: "second remote" });
  check.resolve({ id: "a", text: "first remote" });
  await settle();
  expect(ui.queryByText("- second remote")).toBeTruthy();
  expect(ui.queryByText("- first remote")).toBeNull();
});

it("keeps the saved text when a late event has the text from before the last two saves", async () => {
  const ui = await savedNote(() => "very new original");
  ui.editor.dispatch({ changes: { from: 0, insert: "very " } });
  fireEvent.blur(ui.editor.contentDOM);
  await waitFor(() => expect(ui.save).toHaveBeenCalledTimes(2));
  await settle();
  emitCell("PARAGRAPH", lateCell);
  expect(ui.editor.state.doc.toString()).toBe("very new original");
  await settle();
  emitCell("PARAGRAPH", { ...lateCell, text: "new original" });
  expect(ui.editor.state.doc.toString()).toBe("very new original");
});

it.each(["reload", "sync"])("removes the error when a good %s of the note is too old to use", async path => {
  const ui = await draftNote();
  await settle();
  const original = api.getMockImplementation()!;
  api.mockImplementation(async (method, params) => {
    if (method === "zeppelin.note.get") throw new Error("HTTP 500");
    return original(method, params);
  });
  void queryClient.invalidateQueries({ queryKey: [connection.id] });
  await ui.findByText(/HTTP 500/);
  api.mockImplementation(original);
  const reads = holdReads();
  if (path === "reload") fireEvent.click(ui.getByText("Retry"));
  else dispatchSidecarNotification({ method: "zeppelin.live.event", params: { sessionId: "live", op: "CLOSED", data: {} } });
  await waitFor(() => expect(reads).toHaveLength(1));
  if (path === "reload") emitCell("PARAGRAPH", { id: "a", text: "newer" });
  else {
    fireEvent.click(ui.container.querySelector(".para-menu-btn")!);
    fireEvent.click(ui.getByText("Width"));
    fireEvent.click(ui.getByText("1/2"));
    await waitFor(() => expect(callsOf("zeppelin.paragraph.config")).toBe(1));
    await settle();
  }
  expect(ui.queryByText(/HTTP 500/)).toBeTruthy();
  reads[0].resolve(noteWith("original"));
  await waitFor(() => expect(ui.queryByText(/HTTP 500/)).toBeNull());
});

it("goes to the requested cell when the note opens, and also in an open note", async () => {
  const paragraphs = ["a", "b", "c"].map((id) => ({ id, text: `print("${id}")` }));
  api.mockImplementation(async method => method === "zeppelin.note.get" ? { id: "n", name: "Test", paragraphs } : null);
  requestAppSelection("test:n", "2");
  const { container } = render(() => <ZeppelinView conn={connection} noteId="n" tabKey="test:n" />);
  const activeCell = () => [...container.querySelectorAll(".pblock")].findIndex((cell) => cell.classList.contains("selected")) + 1;
  await waitFor(() => expect(activeCell()).toBe(2));
  requestAppSelection("test:n", "3");
  await waitFor(() => expect(activeCell()).toBe(3));
});

it("keeps the requested cell in view while the cells above it get their height, until the user scrolls", async () => {
  let top = 1000;
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(() => top);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(100);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
  onTestFinished(() => void vi.restoreAllMocks());
  const paragraphs = ["a", "b", "c"].map((id) => ({ id, text: `print("${id}")` }));
  api.mockImplementation(async method => method === "zeppelin.note.get" ? { id: "n", name: "Test", paragraphs } : null);
  requestAppSelection("test:n", "3");
  const { container } = render(() => <ZeppelinView conn={connection} noteId="n" tabKey="test:n" />);
  await waitFor(() => expect(container.querySelector(".pg-scroll")?.scrollTop).toBe(800));
  top = 5000;
  await waitFor(() => expect(container.querySelector(".pg-scroll")?.scrollTop).toBe(4800));
  fireEvent.wheel(container.querySelector(".pg-scroll")!);
  top = 9000;
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(container.querySelector(".pg-scroll")?.scrollTop).toBe(4800);
});

const deleteOnServer = () => {
  const previous = api.getMockImplementation()!;
  api.mockImplementation(async (method, params) => {
    if (method === "zeppelin.live.open") return previous(method, params);
    throw new Error("No such note: n (HTTP 404)");
  });
};
const NOTE_IS_GONE = /This note is not on the server now/;

it("keeps the cells and the unsaved text when a save finds that the note is gone", async () => {
  clearMessages();
  const { editor, container, findByText } = await draftNote();
  deleteOnServer();
  editor.dispatch({ changes: { from: 0, insert: "my " } });
  fireEvent.blur(editor.contentDOM);
  await findByText(NOTE_IS_GONE);
  const current = EditorView.findFromDOM(container.querySelector<HTMLElement>(".cm-content")!)!;
  expect(current.state.doc.toString()).toBe("my original");
  expect(messages().some(({ text }) => text.includes("Cell was removed"))).toBe(false);
});

it("tells that the note is gone when the server sends a list without it", async () => {
  const { container, findByText } = await draftNote();
  deleteOnServer();
  dispatchSidecarNotification({ method: "zeppelin.live.event", params: { sessionId: "live", op: "NOTE_MISSING", data: {} } });
  await findByText(NOTE_IS_GONE);
  expect(container.querySelector(".cm-content")).toBeTruthy();
});

it("changes the title of the tab when a different user renames the note", async () => {
  setState({ tabs: [{ key: "test:n", kind: "note", title: "Test", connectionId: "local", noteId: "n" }] });
  onTestFinished(() => setState({ tabs: [] }));
  await draftNote();
  const note = { id: "n", name: "New name", path: "/team/New name", paragraphs: [{ id: "a", text: "original" }] };
  dispatchSidecarNotification({ method: "zeppelin.live.event", params: { sessionId: "live", op: "NOTE", data: { note } } });
  await waitFor(() => expect(state.tabs[0].title).toBe("New name"));
});

it("shows one short message for a note that the server never had", async () => {
  api.mockImplementation(async method => {
    if (method === "zeppelin.live.open") return { sessionId: "live" };
    throw new Error("No such note: n (HTTP 404)");
  });
  const { findByText } = render(() => <ZeppelinView conn={connection} noteId="n" tabKey="test:n" />);
  await findByText("This note is not on the server now.", {}, { timeout: 5000 });
  dispatchSidecarNotification({ method: "zeppelin.live.event", params: { sessionId: "live", op: "ERROR_INFO", data: { info: "HTTP 404 Not Found" } } });
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(messages().some(({ text }) => text.includes("404"))).toBe(false);
});

it("tells the lists of notes when a different user renames or deletes the open note", async () => {
  const changed = vi.fn();
  window.addEventListener(NOTES_CHANGED_EVENT, changed);
  onTestFinished(() => window.removeEventListener(NOTES_CHANGED_EVENT, changed));
  const { findByText } = await draftNote();
  const emit = (op: string, data: object) =>
    dispatchSidecarNotification({ method: "zeppelin.live.event", params: { sessionId: "live", op, data } });
  const paragraphs = [{ id: "a", text: "original" }];
  emit("NOTE", { note: { id: "n", name: "Test", paragraphs } });
  expect(changed).not.toHaveBeenCalled();
  emit("NOTE", { note: { id: "n", name: "Renamed", paragraphs } });
  await waitFor(() => expect(changed).toHaveBeenCalledOnce());
  deleteOnServer();
  emit("NOTE_MISSING", {});
  await findByText(NOTE_IS_GONE);
  expect(changed).toHaveBeenCalledTimes(2);
  expect(changed.mock.lastCall![0].detail).toBe("local");
});

it("ends a waiting cell when the run finds that the note is gone", async () => {
  const { editor, container, findByText } = await draftNote();
  deleteOnServer();
  const previous = api.getMockImplementation()!;
  api.mockImplementation(async (method, params) => (method === "zeppelin.paragraph.get" ? { id: "a", text: "original" } : previous(method, params)));
  fireEvent.keyDown(editor.contentDOM, { key: "Enter", code: "Enter", shiftKey: true });
  await waitFor(() => expect(api.mock.calls.some(([method]) => method === "zeppelin.paragraph.run")).toBe(true));
  await findByText(NOTE_IS_GONE);
  await waitFor(() => expect(container.textContent).toContain("Stopped"));
  expect(container.textContent).not.toContain("Waiting to run");
});
