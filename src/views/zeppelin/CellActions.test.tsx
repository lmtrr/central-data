// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import DialogHost from "../../components/DialogHost";
import type { Connection } from "../../connections/types";
import { fallbackMenu } from "../../contextmenu";
import { headerActions } from "../../breadcrumb";
import { setState, setSetting } from "../../store";
import { dispatchSidecarNotification } from "../../sidecarEvents";
import { queryClient } from "../spark/query";
import ZeppelinView from "./ZeppelinView";

const api = vi.hoisted(() => vi.fn());
const invoke = vi.hoisted(() => vi.fn());
vi.mock("../../sidecar", () => ({ callSidecar: api }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/api/core", async original => ({ ...await original<object>(), invoke }));

afterEach(() => { vi.unstubAllEnvs(); cleanup(); queryClient.clear(); localStorage.clear(); api.mockReset(); invoke.mockReset(); setSetting("timeZone", "local"); });

const connection = { id: "local", name: "Test", type: "zeppelin", url: "http://localhost" } as Connection;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function open(cells: Record<string, unknown>[], live = true, editors = cells.length, conn = connection) {
  const calls = (method: string) => api.mock.calls.filter(([m]) => m === method).map(([, p]) => p);
  api.mockImplementation(async (method, params) => {
    if (method === "zeppelin.note.get") return { id: "n", name: "Test", paragraphs: cells };
    if (method === "zeppelin.live.open") return live ? { sessionId: "s" } : null;
    if (method === "zeppelin.paragraph.get") return cells.find(c => c.id === params.paragraphId);
    return null;
  });
  setState({ activeTab: "test:n" });
  const ui = render(() => <><ZeppelinView conn={conn} noteId="n" tabKey="test:n" />{headerActions()}</>);
  await waitFor(() => expect(ui.container.querySelectorAll(".cm-content")).toHaveLength(editors));
  const event = (op: string, data: unknown) => dispatchSidecarNotification({ method: "zeppelin.live.event", params: { sessionId: "s", op, data } });
  return { ui, calls, event };
}
const abc = () => ["a", "b", "c"].map(id => ({ id, status: "READY", text: id }));

it("runs the cell of the title field with Shift+Enter", async () => {
  const { ui, calls } = await open(abc());
  const title = ui.container.querySelectorAll<HTMLInputElement>(".para-title")[2];
  title.focus();
  fireEvent.pointerDown(title); fireEvent.mouseDown(title); fireEvent.click(title);
  fireEvent.keyDown(title, { key: "Enter", shiftKey: true });
  await waitFor(() => expect(calls("zeppelin.paragraph.run")).toHaveLength(1));
  expect(calls("zeppelin.paragraph.run")[0].paragraphId).toBe("c");
});

it("moves the cell of the title field with Option+Command+Arrow", async () => {
  const { ui, calls } = await open(abc());
  const title = ui.container.querySelectorAll<HTMLInputElement>(".para-title")[1];
  title.focus(); fireEvent.click(title);
  fireEvent.keyDown(title, { key: "ArrowDown", altKey: true, metaKey: true });
  await sleep(20);
  expect(calls("zeppelin.paragraph.move").map(p => p.paragraphId)).toEqual(["b"]);
});

it("names each code editor by the place of its cell, also after a move", async () => {
  const { ui } = await open(abc());
  const code = (name: string) => screen.getByRole("textbox", { name }).textContent;
  expect(["Code of cell 1", "Code of cell 2", "Code of cell 3"].map(code)).toEqual(["a", "b", "c"]);
  const title = ui.container.querySelectorAll<HTMLInputElement>(".para-title")[1];
  title.focus();
  fireEvent.keyDown(title, { key: "ArrowDown", altKey: true, metaKey: true });
  expect(["Code of cell 1", "Code of cell 2", "Code of cell 3"].map(code)).toEqual(["a", "c", "b"]);
});

it.each(["ArrowDown", "ArrowUp"])("keeps the focus in a cell that moves with the keyboard: %s", async key => {
  const { ui } = await open(abc());
  const title = ui.container.querySelectorAll<HTMLInputElement>(".para-title")[1];
  title.focus();
  fireEvent.keyDown(title, { key, altKey: true, metaKey: true });
  expect([...ui.container.querySelectorAll(".para-title")].indexOf(title)).toBe(key === "ArrowUp" ? 0 : 2);
  expect(document.activeElement).toBe(title);
});

it("keeps the cursor in its place when another client moves the cell", async () => {
  const { ui, event } = await open(abc());
  const editor = ui.container.querySelectorAll<HTMLElement>(".cm-content")[1];
  const view = EditorView.findFromDOM(editor)!;
  view.focus();
  view.dispatch({ selection: { anchor: 1 } });
  const cursor = () => {
    const { anchorNode, anchorOffset } = document.getSelection()!;
    return [editor.contains(anchorNode), anchorOffset];
  };
  expect(cursor()).toEqual([true, 1]);
  event("PARAGRAPH_MOVED", { id: "b", index: 2 });
  await waitFor(() => expect([...ui.container.querySelectorAll(".cm-content")].indexOf(editor)).toBe(2));
  expect(document.activeElement).toBe(editor);
  expect(cursor()).toEqual([true, 1]);
  // One event can bring a new order and a shorter text.
  event("NOTE", { note: { id: "n", name: "Test", paragraphs: [["b", ""], ["a", "a"], ["c", "c"]].map(([id, text]) => ({ id, status: "READY", text })) } });
  await waitFor(() => expect(editor.textContent).toBe(""));
  expect(document.activeElement).toBe(editor);
});

it("sends quick moves of a cell one after the other, and keeps the last place", async () => {
  const { ui, calls, event } = await open(abc());
  const replies: (() => void)[] = [];
  const reply = api.getMockImplementation()!;
  api.mockImplementation((method, params) => method === "zeppelin.paragraph.move"
    ? new Promise(resolve => replies.push(() => resolve(null))) : reply(method, params));
  const order = () => [...ui.container.querySelectorAll(".cm-content")].map(el => el.textContent);
  const title = ui.container.querySelector<HTMLInputElement>(".para-title")!;
  title.focus(); fireEvent.click(title);
  const reads = calls("zeppelin.note.get").length;
  for (let i = 0; i < 2; i++) fireEvent.keyDown(title, { key: "ArrowDown", altKey: true, metaKey: true });
  await sleep(20);
  expect(calls("zeppelin.paragraph.move").map(p => p.index)).toEqual([1]);
  event("PARAGRAPH_MOVED", { id: "a", index: 1 });
  event("NOTE", { note: { id: "n", name: "Test", paragraphs: ["b", "a", "c"].map(id => ({ id, status: "READY", text: id })) } });
  replies[0]();
  await waitFor(() => expect(calls("zeppelin.paragraph.move").map(p => p.index)).toEqual([1, 2]));
  await sleep(20);
  expect(order()).toEqual(["b", "c", "a"]);
  expect(calls("zeppelin.note.get")).toHaveLength(reads);
  replies[1]();
  await waitFor(() => expect(calls("zeppelin.note.get")).toHaveLength(reads + 1));
});

it.each([[true, "b"], [false, "new"]])("gives the cursor to a new cell only while the user stays in place: %s", async (movesAway, focused) => {
  const { ui, event } = await open(abc());
  let answer!: (id: string) => void;
  const reply = api.getMockImplementation()!;
  api.mockImplementation((method, params) => method === "zeppelin.paragraph.add"
    ? new Promise(resolve => { answer = resolve; }) : reply(method, params));
  const editors = () => [...ui.container.querySelectorAll<HTMLElement>(".cm-content")];
  editors()[0].focus();
  fireEvent.keyDown(editors()[0], { code: "KeyB", key: "b", ctrlKey: true, altKey: true });
  await waitFor(() => expect(answer).toBeDefined());
  if (movesAway) editors()[1].focus();
  answer("new");
  await sleep(20);
  event("PARAGRAPH_ADDED", { index: 1, paragraph: { id: "new", status: "READY", text: "new" } });
  await waitFor(() => expect(editors()).toHaveLength(4));
  await sleep(50);
  expect(document.activeElement?.textContent).toBe(focused);
});

async function openWithWaitingMove() {
  const opened = await open(abc());
  const { ui } = opened;
  let settle!: { accept: () => void; refuse: () => void };
  const reply = api.getMockImplementation()!;
  api.mockImplementation((method, params) => {
    if (method === "zeppelin.paragraph.move") return new Promise((resolve, reject) => {
      settle = { accept: () => resolve(null), refuse: () => reject(new Error("Zeppelin returned HTTP 403")) };
    });
    // The read after the move does not end, as if a live event made it too old.
    return method === "zeppelin.note.get" ? new Promise(() => {}) : reply(method, params);
  });
  const title = ui.container.querySelector<HTMLInputElement>(".para-title")!;
  title.focus();
  fireEvent.click(title);
  fireEvent.keyDown(title, { key: "ArrowDown", altKey: true, metaKey: true });
  await waitFor(() => expect(settle).toBeDefined());
  const order = () => [...ui.container.querySelectorAll(".cm-content")].map(el => el.textContent);
  expect(order()).toEqual(["b", "a", "c"]);
  return { ...opened, settle, order };
}

it("shows the order of the server again when the server refuses a move", async () => {
  const { settle, order } = await openWithWaitingMove();
  settle.refuse();
  await waitFor(() => expect(order()).toEqual(["a", "b", "c"]));
});

it("shows the move of another client that arrives during a move of the user", async () => {
  const { settle, order, event } = await openWithWaitingMove();
  event("PARAGRAPH_MOVED", { id: "c", index: 0 });
  event("NOTE", { note: { id: "n", name: "Test", paragraphs: ["c", "a", "b"].map(id => ({ id, status: "READY", text: id })) } });
  settle.accept();
  await waitFor(() => expect(order()).toEqual(["c", "a", "b"]));
});

it("does not offer to show or hide cells in a note without cells", async () => {
  const { ui } = await open([]);
  fireEvent.click(ui.getByTitle("More"));
  const items = [...document.querySelectorAll<HTMLElement>("[role^=menuitem]")].filter(el => /All/.test(el.textContent ?? ""));
  expect(items.map(el => [el.textContent, el.getAttribute("aria-disabled")]))
    .toEqual([["Hide All Code", "true"], ["Hide All Output", "true"], ["Collapse All", "true"]]);
});

it("does not offer to copy marked cells that another client removed", async () => {
  localStorage.setItem("zeppelin.selection:test:n", '["a"]');
  const { ui, event } = await open(abc());
  await sleep(20);
  fireEvent.click(ui.getByLabelText("Select cell 2 for execution"));
  await ui.findByText("Copy selected");
  event("PARAGRAPH_REMOVED", { id: "b" });
  await waitFor(() => expect(ui.queryByText("Copy selected")).toBeNull());
  expect(ui.getByText("Restore selection (1)")).toBeTruthy();
});

it("goes to the next match after a replacement that contains the search text", async () => {
  const { ui } = await open([{ id: "a", text: "df df" }]);
  const editor = EditorView.findFromDOM(ui.container.querySelector<HTMLElement>(".cm-content")!)!;
  fireEvent.click(ui.getByTitle("Find in notebook"));
  fireEvent.input(ui.getByLabelText("Search notebook"), { target: { value: "df" } });
  fireEvent.input(ui.getByLabelText("Replacement"), { target: { value: "df2" } });
  fireEvent.click(ui.getByText("Replace selected"));
  await waitFor(() => expect(editor.state.doc.toString()).toBe("df2 df"));
  await waitFor(() => expect(ui.container.querySelectorAll(".note-hit")).toHaveLength(1));
  fireEvent.click(ui.getByText("Replace selected"));
  await waitFor(() => expect(editor.state.doc.toString()).toBe("df2 df2"));
  await waitFor(() => expect(ui.getByText<HTMLButtonElement>("Replace selected").disabled).toBe(true));
});

it("does not send a cell without code, because the server does not report its end", async () => {
  const { ui, calls } = await open([
    { id: "a", text: "a", status: "FINISHED" }, { id: "b", text: "%md\n ", status: "FINISHED" }, { id: "c", text: "", status: "FINISHED" },
  ]);
  for (const button of ui.getAllByTitle("Run cell").slice(1)) fireEvent.click(button);
  for (const i of [1, 2, 3]) fireEvent.click(ui.getByLabelText(`Select cell ${i} for execution`));
  fireEvent.click(ui.getByText("Run selected (3)"));
  await ui.findByText("Queue 1 / 1");
  await waitFor(() => expect(calls("zeppelin.paragraph.run").map(p => p.paragraphId)).toEqual(["a"]));
});

it.each(["Stop queue", "Stop all"])("does not warn about a lost queue after %s, also if the event comes before the reply", async label => {
  const { ui, calls, event } = await open(abc());
  const normal = api.getMockImplementation()!;
  const reply = Promise.withResolvers<null>();
  api.mockImplementation((method, params) =>
    method === "zeppelin.paragraph.cancel" || method === "zeppelin.note.stopAll" ? reply.promise : normal(method, params));
  fireEvent.click(ui.getByLabelText("Select cell 1 for execution"));
  fireEvent.click(ui.getByText("Run selected (1)"));
  await waitFor(() => expect(calls("zeppelin.paragraph.run")).toHaveLength(1));
  event("PARAGRAPH", { paragraph: { id: "a", text: "a", status: "RUNNING", dateStarted: "Dec 23, 2026, 2:03:50 PM" } });
  fireEvent.click(ui.queryByText(label) ?? ui.getByTitle(label));
  event("PARAGRAPH", { paragraph: { id: "a", text: "a", status: "ABORT", dateStarted: "Dec 23, 2026, 2:03:50 PM", dateFinished: "Dec 23, 2026, 2:03:51 PM" } });
  await waitFor(() => expect(ui.queryByText("Stop queue")).toBeNull());
  reply.resolve(null);
  await sleep(20);
  ui.unmount(); queryClient.clear();
  const again = await open(abc());
  expect(again.ui.queryByText("Review last submission")).toBeNull();
});

it.each(["Run Below", "Run Above"])("%s runs nothing when the cell of the open menu is gone", async label => {
  const { ui, calls, event } = await open(abc());
  await sleep(50);
  fireEvent.click(ui.container.querySelectorAll(".para-menu-btn")[1]);
  event("PARAGRAPH_REMOVED", { id: "b" });
  await waitFor(() => expect(ui.container.querySelectorAll(".pblock")).toHaveLength(2));
  fireEvent.click(ui.getByText(label));
  await sleep(100);
  expect(calls("zeppelin.paragraph.run").map(p => p.paragraphId)).toEqual([]);
});

it("shows the time of a cell in the time zone of the settings when a live event gives the offset of the server", async () => {
  setSetting("timeZone", "utc");
  const cell = (time: string) => ({ id: "a", status: "FINISHED", text: "a", dateStarted: `2026-12-23T${time}`, dateFinished: `2026-12-23T${time}` });
  const { ui, event } = await open([cell("14:03:54")], true, 1, { ...connection, id: "live-offset" });
  const shown = () => ui.container.querySelector(".run-extra")!.textContent;
  expect(shown()).toContain("2026-12-23 14:03:54");
  event("PARAGRAPH", { paragraph: cell("14:03:54"), offsets: { "2026-12-23T14:03:54": 540 } });
  await waitFor(() => expect(shown()).toContain("2026-12-23 05:03:54"));
  expect(ui.getByTitle("The clock of the Zeppelin server shows 2026-12-23 14:03:54.", { exact: false })).toBeTruthy();
  event("PARAGRAPH", { paragraph: cell("15:03:54") });
  await waitFor(() => expect(shown()).toContain("2026-12-23 06:03:54"));
});

it("takes the offset from the jobs of a server in UTC when there is no live connection", async () => {
  setSetting("timeZone", "utc");
  const cell = { id: "a", status: "FINISHED", text: "a", dateStarted: "2026-12-23T14:03:54", dateFinished: "2026-12-23T14:03:55" };
  const { ui } = await open([cell], false, 1, { ...connection, id: "job-offset" });
  const answer = api.getMockImplementation()!;
  api.mockImplementation(async (method, params) => method === "zeppelin.note.jobs"
    ? { isRunning: false, paragraphs: [{ id: "a", status: "FINISHED", started: "Wed Dec 23 14:03:54 UTC 2026", finished: "Wed Dec 23 14:03:55 UTC 2026" }] }
    : answer(method, params));
  await waitFor(() => expect(ui.getByTitle("The clock of the Zeppelin server shows 2026-12-23 14:03:55.", { exact: false })).toBeTruthy(), { timeout: 8000 });
}, 10000);

it("shows the clock of the server in the title row when the setting is UTC", async () => {
  setSetting("timeZone", "utc");
  vi.stubEnv("TZ", "Asia/Ho_Chi_Minh");
  const { ui } = await open([{ id: "a", text: "a", status: "FINISHED", dateStarted: "Dec 23, 2026, 2:03:50 PM", dateFinished: "Dec 23, 2026, 2:03:54 PM" }]);
  expect(ui.container.querySelector(".ptitle-row .run-info")?.textContent).toContain("2026-12-23 14:03:54");
  expect(ui.getByTitle("The clock of the Zeppelin server shows this time.", { exact: false }).textContent).toContain("14:03:54");
});

it("keeps the keyboard in the replacement field after a replacement", async () => {
  const { ui } = await open([{ id: "a", text: "df df" }]);
  fireEvent.click(ui.getByTitle("Find in notebook"));
  fireEvent.input(ui.getByLabelText("Search notebook"), { target: { value: "df" } });
  const field = ui.getByLabelText("Replacement");
  fireEvent.input(field, { target: { value: "x" } });
  field.focus();
  fireEvent.keyDown(field, { key: "Enter" });
  const editor = EditorView.findFromDOM(ui.container.querySelector<HTMLElement>(".cm-content")!)!;
  await waitFor(() => expect(editor.state.doc.toString()).toBe("x df"));
  await waitFor(() => expect(document.activeElement).toBe(field));
});

it("runs the cell of a title that already had the focus", async () => {
  const { ui, calls } = await open(abc());
  const title = ui.container.querySelectorAll<HTMLInputElement>(".para-title")[1];
  title.focus();
  fireEvent.keyDown(title, { key: "ArrowDown", altKey: true });
  fireEvent.click(title);
  fireEvent.keyDown(title, { key: "Enter", shiftKey: true });
  await waitFor(() => expect(calls("zeppelin.paragraph.run").map(p => p.paragraphId)).toEqual(["b"]));
});

it("keeps the earlier matches after a replacement of a later one, also after an edit", async () => {
  const { ui } = await open([{ id: "a", text: "0123456789 df df df" }]);
  const editor = EditorView.findFromDOM(ui.container.querySelector<HTMLElement>(".cm-content")!)!;
  const hits = () => ui.container.querySelectorAll(".note-hit").length;
  fireEvent.click(ui.getByTitle("Find in notebook"));
  fireEvent.input(ui.getByLabelText("Search notebook"), { target: { value: "df" } });
  const field = ui.getByLabelText<HTMLInputElement>("Replacement");
  fireEvent.input(field, { target: { value: "df2" } });
  fireEvent.keyDown(field, { key: "ArrowDown" });
  fireEvent.click(ui.getByText("Replace selected"));
  await waitFor(() => expect(hits()).toBe(2));
  expect(document.activeElement).toBe(field);
  for (const left of [1, 0]) {
    fireEvent.click(ui.getByText("Replace selected"));
    await waitFor(() => expect(hits()).toBe(left));
  }
  expect(editor.state.doc.toString()).toBe("0123456789 df2 df2 df2");
  editor.dispatch({ changes: { from: 0, to: 11 } });
  await waitFor(() => expect(hits()).toBe(3));
});

it("replaces all matches of the note with one change for each cell, but not the text that it replaced before", async () => {
  const { ui } = await open([{ id: "a", text: "df df x df" }, { id: "b", text: "none" }, { id: "c", text: "y df" }]);
  render(() => <DialogHost />);
  const texts = () => [...ui.container.querySelectorAll<HTMLElement>(".cm-content")].map(el => EditorView.findFromDOM(el)!.state.doc.toString());
  fireEvent.click(ui.getByTitle("Find in notebook"));
  fireEvent.input(ui.getByLabelText("Search notebook"), { target: { value: "df" } });
  fireEvent.input(ui.getByLabelText("Replacement"), { target: { value: "df2" } });
  fireEvent.click(ui.getByText("Replace selected"));
  await waitFor(() => expect(ui.container.querySelectorAll(".note-hit")).toHaveLength(3));
  expect(texts()[0]).toBe("df2 df x df");
  fireEvent.click(ui.getByText("Replace all…"));
  await screen.findByText("Replace 3 matches in 2 cells?");
  expect(texts()[2]).toBe("y df");
  fireEvent.click(screen.getByText("Replace all", { selector: ".modal button" }));
  await waitFor(() => expect(texts()).toEqual(["df2 df2 x df2", "none", "y df2"]));
  await waitFor(() => expect(ui.getByText<HTMLButtonElement>("Replace all…").disabled).toBe(true));
  undo(EditorView.findFromDOM(ui.container.querySelector<HTMLElement>(".cm-content")!)!);
  expect(texts()[0]).toBe("df2 df x df");
});

it("keeps the width and the disabled state of a cell in its duplicate and in the second part of a split", async () => {
  const config = { colWidth: 6, enabled: false };
  const { ui, calls } = await open([{ id: "a", status: "READY", text: "one\ntwo", config }]);
  const choose = (label: string) => {
    fireEvent.contextMenu(ui.container.querySelector(".para-menu-btn")!);
    fallbackMenu()?.items.find(item => item.label === label)?.onClick?.();
  };
  choose("Duplicate Cell");
  await waitFor(() => expect(calls("zeppelin.paragraph.add")).toMatchObject([{ text: "one\ntwo", config }]));
  await waitFor(() => expect(calls("zeppelin.note.get").length).toBeGreaterThan(1));
  EditorView.findFromDOM(ui.container.querySelector<HTMLElement>(".cm-content")!)!.dispatch({ selection: { anchor: 4 } });
  choose("Split at Cursor");
  await waitFor(() => expect(calls("zeppelin.paragraph.add")).toHaveLength(2));
  expect(calls("zeppelin.paragraph.add")[1]).toMatchObject({ text: "two", config });
});

it("opens the cell menu on a collapsed cell", async () => {
  const collapsed = { editorHide: true, tableHide: true };
  const cells = abc().map(cell => cell.id === "b" ? { ...cell, config: collapsed } : cell);
  const { ui, calls } = await open(cells, true, 2);
  fireEvent.contextMenu(ui.getByLabelText(/^Collapsed cell 2/));
  fallbackMenu()?.items.find(item => item.label === "Move Up")?.onClick?.();
  await waitFor(() => expect(calls("zeppelin.paragraph.move").map(p => p.paragraphId)).toEqual(["b"]));
});

it("disables the menu items that need a cell above or below", async () => {
  const { ui } = await open(abc());
  const disabled = (cell: number) => {
    fireEvent.contextMenu(ui.container.querySelectorAll(".para-menu-btn")[cell]);
    return fallbackMenu()?.items.filter(item => item.disabled && /^(Run|Move)/.test(item.label)).map(item => item.label);
  };
  expect([0, 1, 2].map(disabled)).toEqual([["Run Above", "Move Up"], [], ["Run Below", "Move Down"]]);
});

it("shows the error of a run that could not start two times, for which Zeppelin sends no event", async () => {
  const cells = [{ id: "a", status: "ERROR", text: "%nosuch\nx", results: { code: "ERROR", msg: [{ type: "TEXT", data: "Interpreter nosuch not found" }] } }];
  const { ui, calls } = await open(cells);
  await waitFor(() => expect(calls("zeppelin.live.open")).toHaveLength(1));
  fireEvent.keyDown(ui.container.querySelector(".cm-content")!, { key: "Enter", shiftKey: true });
  await waitFor(() => expect(calls("zeppelin.paragraph.run")).toHaveLength(1));
  expect(ui.container.querySelector(".run-state")!.textContent).toBe("Waiting to run");
  await waitFor(() => expect(ui.container.querySelector(".run-state")!.textContent).toContain("Failed"), { timeout: 2500 });
});

it("opens a collapsed cell with Enter and keeps the focus on the cell", async () => {
  const cells = [{ id: "a", status: "READY", text: "a" }, { id: "b", status: "READY", text: "b", config: { editorHide: true, tableHide: true } }];
  const { ui } = await open(cells, true, 1);
  const row = ui.container.querySelector<HTMLElement>(".pcollapsed-row")!;
  fireEvent.keyDown(ui.container.querySelector(".pblock")!, { key: "ArrowDown" });
  expect(document.activeElement).toBe(row);
  fireEvent.keyDown(row, { key: "Enter" });
  await waitFor(() => expect(ui.container.querySelectorAll(".cm-content")).toHaveLength(2));
  expect(document.activeElement).toBe(ui.container.querySelectorAll(".pblock")[1]);
});

it("goes from the last line of an editor to the next open cell with the arrow key", async () => {
  const cells = [...abc(), { id: "d", status: "READY", text: "d" }].map(c => c.id === "b" ? { ...c, config: { editorHide: true, tableHide: true } } : c);
  const { ui } = await open(cells, true, 3);
  const editors = [...ui.container.querySelectorAll<HTMLElement>(".cm-content")];
  const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });
  EditorView.findFromDOM(editors[0])!.focus();
  press("ArrowDown");
  await waitFor(() => expect(document.activeElement).toBe(editors[1]));
  press("ArrowUp");
  await waitFor(() => expect(document.activeElement).toBe(editors[0]));
  press("ArrowUp");
  expect(document.activeElement).toBe(editors[0]);
});
