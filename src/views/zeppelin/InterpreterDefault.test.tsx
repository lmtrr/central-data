// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { EditorView } from "@codemirror/view";
import { cleanup, fireEvent, render, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { headerActions } from "../../breadcrumb";
import type { Connection } from "../../connections/types";
import { dispatchSidecarNotification } from "../../sidecarEvents";
import { clearMessages, messages } from "../../status";
import { setState } from "../../store";
import type { ZeppelinParagraph } from "../../zeppelin/types";
import { queryClient } from "../spark/query";
import ZeppelinView from "./ZeppelinView";

const api = vi.hoisted(() => vi.fn());
vi.mock("../../sidecar", () => ({ callSidecar: api }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

afterEach(() => { cleanup(); queryClient.clear(); localStorage.clear(); api.mockReset(); clearMessages(); });

const connection = { id: "local", name: "Test", type: "zeppelin", url: "http://localhost" } as Connection;
const SLOW_LIST_MS = 5000;
const OLD_RUN = { status: "FINISHED", dateStarted: "Dec 23, 2026, 2:00:00 PM", dateFinished: "Dec 23, 2026, 2:00:04 PM" };
const NEW_RUN = { status: "FINISHED", dateStarted: "Dec 23, 2026, 3:00:00 PM", dateFinished: "Dec 23, 2026, 3:00:04 PM" };

type Handler = (params: Record<string, unknown>) => unknown;
type Cell = Omit<ZeppelinParagraph, "id">;

function deferred<T = null>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

async function openNote(cells: Cell[], { live = true } = {}) {
  const server = {
    group: "spark",
    groups: [
      { id: "spark", name: "spark", interpreters: ["spark", "sql", "pyspark"] },
      { id: "hive", name: "hive", interpreters: ["sql"] },
    ],
    cells: cells.map((cell, i): ZeppelinParagraph => ({ ...cell, id: "abc"[i] })),
  };
  const runs: string[] = [];
  const cellOf = (params: Record<string, unknown>) => server.cells.find(cell => cell.id === params.paragraphId)!;
  const note = () => structuredClone({ id: "n", name: "Test", defaultInterpreterGroup: server.group, paragraphs: server.cells });
  const handlers: Record<string, Handler> = {
    "zeppelin.note.get": note,
    "zeppelin.note.jobs": () => ({ id: "n", isRunning: true, paragraphs: server.cells.map(({ id, status }) => ({ id, status })) }),
    "zeppelin.live.open": () => (live ? { sessionId: "s" } : null),
    "zeppelin.live.interpreters": () => server.groups,
    "zeppelin.interpreters": () => server.groups.map(({ interpreters, ...group }) =>
      ({ ...group, interpreterGroup: interpreters.map(name => ({ name })) })),
    "zeppelin.live.defaultInterpreter": params => { server.group = params.group as string; return null; },
    "zeppelin.paragraph.get": params => structuredClone(cellOf(params)),
    "zeppelin.paragraph.update": params => { cellOf(params).text = params.text as string; return { saved: true }; },
    "zeppelin.paragraph.run": params => { runs.push(cellOf(params).text!); return null; },
  };
  api.mockImplementation(async (method: string, params) => handlers[method]?.(params) ?? null);
  setState({ activeTab: "test:n" });
  const ui = render(() => <><ZeppelinView conn={connection} noteId="n" tabKey="test:n" />{headerActions()}</>);
  await waitFor(() => expect(ui.container.querySelectorAll(".cm-content")).toHaveLength(cells.length));
  const label = (i = 0) => ui.container.querySelectorAll<HTMLButtonElement>("button.run-interpreter")[i];
  const editor = () => EditorView.findFromDOM(ui.container.querySelector<HTMLElement>(".cm-content")!)!;
  const item = (name: string) => ui.findByText(name, { selector: ".popup .item" });
  const choose = async (...path: string[]) => {
    fireEvent.click(label());
    for (const name of path) fireEvent.click(await item(name));
  };
  const run = (number = 1) => fireEvent.click(ui.getByLabelText(`Run cell ${number}`));
  const emit = (op: string, data: object) =>
    dispatchSidecarNotification({ method: "zeppelin.live.event", params: { sessionId: "s", op, data } });
  const update = (id: string, change: Partial<ZeppelinParagraph>) =>
    emit("PARAGRAPH", { paragraph: { ...server.cells.find(cell => cell.id === id)!, ...change } });
  const calls = (method: string) => api.mock.calls.filter(([name]) => name === method);
  return { ...ui, server, handlers, note, runs, label, editor, item, choose, run, emit, update, calls };
}

const texts = () => messages().map(message => message.text);
const DEFAULT_CHANGED = "The default interpreter of the note is now hive.";
const OTHER_CLIENT = "Another client changed the cell. Check the code and run it again.";
const settle = () => new Promise(resolve => setTimeout(resolve, 50));

it("shows the default of another client after a run, also when a live event arrives during the read", async () => {
  const { server, handlers, note, label, run, runs, update } = await openNote([{ text: "%sql\nselect 1" }]);
  await waitFor(() => expect(label().textContent).toBe("spark.sql"));
  server.group = "hive";
  const read = deferred<unknown>();
  handlers["zeppelin.note.get"] = () => read.promise;
  run();
  await waitFor(() => expect(runs).toHaveLength(1));
  update("a", { status: "RUNNING" });
  read.resolve(note());
  await waitFor(() => expect(label().textContent).toBe("hive.sql"));
  await waitFor(() => expect(texts()).toContain("The default interpreter of the note is now hive. The cell ran with hive.sql."));
});

it("does not read the note for a cell that names its interpreter in full", async () => {
  const { calls, run, runs } = await openNote([{ text: "%hive.sql\nselect 1" }]);
  const reads = calls("zeppelin.note.get").length;
  run();
  await waitFor(() => expect(runs).toHaveLength(1));
  await settle();
  expect(calls("zeppelin.note.get")).toHaveLength(reads);
});

it("waits for the change of the default before a run", async () => {
  const { handlers, server, choose, run, runs } = await openNote([{ text: "%sql\nselect 1" }]);
  const change = deferred();
  handlers["zeppelin.live.defaultInterpreter"] = () => change.promise;
  await choose("Change Note Default", "hive");
  run();
  await settle();
  expect(runs).toEqual([]);
  server.group = "hive";
  change.resolve(null);
  await waitFor(() => expect(runs).toHaveLength(1));
});

it.each(["Run cell 1", "Run all", "Run selected (1)"])("does not start %s when the change of the default fails", async action => {
  const { handlers, choose, runs, calls, getByLabelText, getByTitle, getByText } = await openNote([{ text: "%sql\nselect 1" }]);
  const change = deferred();
  handlers["zeppelin.live.defaultInterpreter"] = () => change.promise;
  fireEvent.click(getByLabelText("Select cell 1 for execution"));
  await choose("Change Note Default", "hive");
  fireEvent.click(action === "Run all" ? getByTitle(action) : action === "Run cell 1" ? getByLabelText(action) : getByText(action));
  change.reject(new Error("no write access"));
  await waitFor(() => expect(texts()).toContain("The run did not start, because the default interpreter of the note did not change."));
  expect(texts().some(text => text.includes("no write access"))).toBe(true);
  expect(runs).toEqual([]);
  expect(calls("zeppelin.note.runAll")).toEqual([]);
});

it("accepts a change of the default when only its reply is missing", async () => {
  const { server, handlers, choose, label } = await openNote([{ text: "%sql\nselect 1" }]);
  handlers["zeppelin.live.defaultInterpreter"] = () => { server.group = "hive"; throw new Error("no answer"); };
  await choose("Change Note Default", "hive");
  await waitFor(() => expect(label().textContent).toBe("hive.sql"));
  expect(messages().filter(message => message.kind === "error")).toEqual([]);
});

it("shows the default of the server when it is not the chosen one", async () => {
  const { handlers, choose, label } = await openNote([{ text: "%sql\nselect 1" }]);
  handlers["zeppelin.live.defaultInterpreter"] = () => null;
  await choose("Change Note Default", "hive");
  await waitFor(() => expect(texts()).toContain("Zeppelin did not change the default interpreter of the note. It is spark."));
  expect(label().textContent).toBe("spark.sql");
});

it("does not offer to change the default while a cell runs", async () => {
  const { label, item } = await openNote([{ text: "%sql\nselect 1" }, { text: "%sql\nselect 2", status: "RUNNING" }]);
  fireEvent.click(label());
  expect((await item("Change Note Default")).getAttribute("aria-disabled")).toBe("true");
});

it("does not change the default when a run started after the menu opened", async () => {
  const { label, item, update, calls } = await openNote([{ text: "%sql\nselect 1" }, { text: "%sql\nselect 2" }]);
  fireEvent.click(label());
  fireEvent.click(await item("Change Note Default"));
  update("b", { status: "RUNNING" });
  fireEvent.click(await item("hive"));
  await waitFor(() => expect(texts()).toContain("Wait for the current run to finish before you change the default interpreter."));
  expect(calls("zeppelin.live.defaultInterpreter")).toEqual([]);
});

async function openQueue(cells: Cell[], options?: { live?: boolean }) {
  const app = await openNote(cells, options);
  await waitFor(() => expect(app.label().textContent).not.toBe("sql"));
  cells.forEach((_, i) => fireEvent.click(app.getByLabelText(`Select cell ${i + 1} for execution`)));
  const start = () => fireEvent.click(app.getByText(`Run selected (${cells.length})`));
  const finish = (id: string) => { app.update(id, { status: "RUNNING" }); app.update(id, NEW_RUN); };
  return { ...app, start, finish };
}

it("reads the default before each cell of the queue and stops before a cell that it changes", async () => {
  const { server, runs, start, finish } = await openQueue([{ text: "%sql\nselect 1" }, { text: "%sql\nselect 2" }]);
  start();
  await waitFor(() => expect(runs).toHaveLength(1));
  server.group = "hive";
  finish("a");
  await waitFor(() => expect(texts()).toContain("Queue stopped. The default interpreter of the note changed to hive."));
  expect(runs).toEqual(["%sql\nselect 1"]);
});

it("waits for the default before the first cell of the queue", async () => {
  const { server, handlers, note, runs, start, calls } = await openQueue([{ text: "%sql\nselect 1" }]);
  const read = deferred<unknown>();
  handlers["zeppelin.note.get"] = () => read.promise;
  const reads = calls("zeppelin.note.get").length;
  start();
  await waitFor(() => expect(calls("zeppelin.note.get")).toHaveLength(reads + 1));
  expect(runs).toEqual([]);
  server.group = "hive";
  read.resolve(note());
  await waitFor(() => expect(texts()).toContain("Queue stopped. The default interpreter of the note changed to hive."));
  expect(runs).toEqual([]);
});

it("continues the queue when the read of the default fails", async () => {
  const { handlers, runs, start, finish, calls } = await openQueue([{ text: "%sql\nselect 1" }, { text: "%sql\nselect 2" }]);
  const reads = calls("zeppelin.note.get").length;
  handlers["zeppelin.note.get"] = () => { throw new Error("no answer"); };
  start();
  await waitFor(() => expect(runs).toHaveLength(1));
  finish("a");
  await waitFor(() => expect(runs).toHaveLength(2));
  expect(calls("zeppelin.note.get")).toHaveLength(reads + 2);
});

it("does not start a cell of the queue after a stop during the read of the default", async () => {
  const { handlers, note, runs, start, calls, getByText, queryByText } = await openQueue([{ text: "%sql\nselect 1" }]);
  const read = deferred<unknown>();
  handlers["zeppelin.note.get"] = () => read.promise;
  const reads = calls("zeppelin.note.get").length;
  start();
  await waitFor(() => expect(calls("zeppelin.note.get")).toHaveLength(reads + 1));
  fireEvent.click(getByText("Stop queue"));
  read.resolve(note());
  await waitFor(() => expect(queryByText("Stop queue")).toBeNull());
  expect(runs).toEqual([]);
});

it("runs a cell with a group name without a message when the default changes", async () => {
  const { server, label, run, runs } = await openNote([{ text: "%spark\n1" }]);
  await settle();
  server.group = "hive";
  run();
  await waitFor(() => expect(runs).toHaveLength(1));
  await settle();
  expect(label().textContent).toBe("spark");
  expect(texts().filter(text => text.startsWith(DEFAULT_CHANGED))).toEqual([]);
});

it("continues the queue when the changed default does not change a cell with a group name", async () => {
  const { server, runs, start, finish } = await openQueue([{ text: "%spark\n1" }, { text: "%spark\n2" }]);
  server.group = "hive";
  start();
  await waitFor(() => expect(runs).toHaveLength(1));
  finish("a");
  await waitFor(() => expect(runs).toHaveLength(2));
});

it("locks the interpreter of each cell of Run all until the cell finished in this run", async () => {
  const { label, update, emit, getByTitle, calls } = await openNote([
    { text: "%sql\nselect 1", ...OLD_RUN }, { text: "%sql\nselect 2", ...OLD_RUN }, { text: "%sql\nselect 3", ...OLD_RUN },
  ]);
  const locked = () => [0, 1, 2].map(i => label(i).disabled);
  fireEvent.click(getByTitle("Run all"));
  await waitFor(() => expect(calls("zeppelin.note.jobs")).toHaveLength(1));
  await settle();
  expect(locked()).toEqual([true, true, true]);
  update("a", { status: "RUNNING" });
  update("a", NEW_RUN);
  expect(locked()).toEqual([false, true, true]);
  emit("NOTE_RUNNING_STATUS", { status: false });
  expect(locked()).toEqual([false, false, false]);
});

it("loads the groups again when the menu opens and when the settings close", async () => {
  const { server, label, item, getByTitle, findByRole, calls, container } = await openNote([{ text: "%sql\nselect 1" }]);
  await waitFor(() => expect(label().textContent).toBe("spark.sql"));
  server.groups.push({ id: "md", name: "md", interpreters: ["md"] });
  fireEvent.click(label());
  await item("hive.sql");
  await settle();
  fireEvent.keyDown(window, { key: "Escape" });
  fireEvent.click(label());
  await item("md.md");
  fireEvent.keyDown(window, { key: "Escape" });
  await settle();
  const loads = calls("zeppelin.live.interpreters").length;
  fireEvent.click(getByTitle("Dependencies and interpreter settings"));
  fireEvent.click(await findByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(calls("zeppelin.live.interpreters")).toHaveLength(loads + 1));
  expect(container.querySelector(".zep-settings")).toBeNull();
});

it.each(["Run cell 1", "Run all", "Run selected (1)"])("does not start %s with a text that the user did not see when there is no live connection", async action => {
  const { server, editor, run, runs, calls, getByLabelText, getByTitle, getByText } = await openNote([{ text: "%sql\nselect 1" }], { live: false });
  fireEvent.click(getByLabelText("Select cell 1 for execution"));
  server.cells[0].text = "%sql\ndrop table a";
  editor().focus();
  fireEvent.click(action === "Run all" ? getByTitle(action) : action === "Run cell 1" ? getByLabelText(action) : getByText(action));
  await waitFor(() => expect(texts()).toContain("Another client changed the cell. Check the code and run it again."));
  expect(runs).toEqual([]);
  expect(calls("zeppelin.note.runAll")).toEqual([]);
  expect(editor().state.doc.toString()).toBe("%sql\ndrop table a");
  await settle();
  run();
  await waitFor(() => expect(runs).toEqual(["%sql\ndrop table a"]));
});

it("shows a busy button and uses REST when the live list is slow", async () => {
  const slow = deferred();
  const opened = openNote([{ text: "%sql\nselect 1" }]);
  const answer = api.getMockImplementation()!;
  api.mockImplementation((method, params) => method === "zeppelin.live.interpreters" ? slow.promise : answer(method, params));
  const { label, item, calls } = await opened;
  await waitFor(() => expect(calls("zeppelin.live.interpreters")).toHaveLength(1));
  await settle();
  fireEvent.click(label());
  expect(label().getAttribute("aria-busy")).toBe("true");
  await waitFor(() => item("hive.sql"), { timeout: SLOW_LIST_MS });
  expect(label().getAttribute("aria-busy")).not.toBe("true");
}, 2 * SLOW_LIST_MS);

it("uses REST when the live list fails", async () => {
  const opened = openNote([{ text: "%sql\nselect 1" }]);
  const answer = api.getMockImplementation()!;
  api.mockImplementation(async (method, params) => {
    if (method === "zeppelin.live.interpreters") throw new Error("no answer");
    return answer(method, params);
  });
  const { choose, editor } = await opened;
  await choose("hive.sql");
  await waitFor(() => expect(editor().state.doc.toString()).toBe("%hive.sql\nselect 1"));
});

it("runs the unsaved edit with the chosen interpreter", async () => {
  const { editor, choose, run, runs } = await openNote([{ text: "%sql\nselect 1" }]);
  editor().dispatch({ changes: { from: 13, insert: "2" } });
  await choose("hive.sql");
  await waitFor(() => expect(editor().state.doc.toString()).toBe("%hive.sql\nselect 12"));
  run();
  await waitFor(() => expect(runs).toEqual(["%hive.sql\nselect 12"]));
});

it("keeps the chosen interpreter when a live event brings the old text before the save ends", async () => {
  const { handlers, editor, choose, label, update, server, calls } = await openNote([{ text: "%sql\nselect 1" }]);
  const save = deferred<unknown>();
  handlers["zeppelin.paragraph.update"] = () => save.promise;
  await choose("hive.sql");
  await waitFor(() => expect(calls("zeppelin.paragraph.update")).toHaveLength(1));
  update("a", { text: "%sql\nselect 1" });
  server.cells[0].text = "%hive.sql\nselect 1";
  save.resolve({ saved: true });
  await settle();
  expect(editor().state.doc.toString()).toBe("%hive.sql\nselect 1");
  expect(label().textContent).toBe("hive.sql");
});

it.each([
  ["Run cell 1", "zeppelin.paragraph.get", "The cell changed during save. Check the code and run it again."],
  ["Run all", "zeppelin.note.get", "The notebook changed during save. Check the cells before running again."],
  ["Run selected (1)", "zeppelin.paragraph.get", "Queue stopped. A cell changed or could not be saved."],
])("keeps an edit that the user saved while %s reads the server text", async (action, method, message) => {
  const { handlers, server, note, editor, runs, calls, getByLabelText, getByTitle, getByText } =
    await openNote([{ text: "%hive.sql\nselect 1" }], { live: false });
  fireEvent.click(getByLabelText("Select cell 1 for execution"));
  const old = method === "zeppelin.note.get" ? note() : structuredClone(server.cells[0]);
  const read = deferred<unknown>();
  handlers[method] = () => read.promise;
  const reads = calls(method).length;
  fireEvent.click(action === "Run all" ? getByTitle(action) : action === "Run cell 1" ? getByLabelText(action) : getByText(action));
  await waitFor(() => expect(calls(method)).toHaveLength(reads + 1));
  editor().dispatch({ changes: { from: editor().state.doc.length, insert: "2" } });
  fireEvent.blur(editor().contentDOM);
  await waitFor(() => expect(server.cells[0].text).toBe("%hive.sql\nselect 12"));
  await settle();
  read.resolve(old);
  await waitFor(() => expect(texts()).toContain(message));
  expect(texts()).not.toContain(OTHER_CLIENT);
  expect(editor().state.doc.toString()).toBe("%hive.sql\nselect 12");
  expect([runs, calls("zeppelin.note.runAll")]).toEqual([[], []]);
});

it("opens a review and keeps the unsaved draft when the server text changed", async () => {
  const { handlers, server, editor, run, runs, calls, findByText } = await openNote([{ text: "%hive.sql\nselect 1" }], { live: false });
  const read = deferred<unknown>();
  handlers["zeppelin.paragraph.get"] = () => read.promise;
  run();
  await waitFor(() => expect(calls("zeppelin.paragraph.get")).toHaveLength(1));
  editor().dispatch({ changes: { from: editor().state.doc.length, insert: "2" } });
  read.resolve({ ...server.cells[0], text: "%hive.sql\ndrop table a" });
  await findByText(/Server text changed/);
  expect(editor().state.doc.toString()).toBe("%hive.sql\nselect 12");
  expect(runs).toEqual([]);
});

it("selects the first cell that another client changed when Run all does not start", async () => {
  const { server, container, getByTitle } = await openNote(["1", "2", "3"].map(n => ({ text: `%hive.sql\nselect ${n}` })), { live: false });
  server.cells[1].text = "%hive.sql\ndrop table b";
  server.cells[2].text = "%hive.sql\ndrop table c";
  fireEvent.click(getByTitle("Run all"));
  await waitFor(() => expect(texts()).toContain(OTHER_CLIENT));
  expect([...container.querySelectorAll(".pblock")].map(block => block.classList.contains("selected"))).toEqual([false, true, false]);
});

it("uses one read of the default for two runs at the same time", async () => {
  const { handlers, note, run, runs, calls } = await openNote([{ text: "%sql\nselect 1" }, { text: "%sql\nselect 2" }]);
  const read = deferred<unknown>();
  handlers["zeppelin.note.get"] = () => read.promise;
  const reads = calls("zeppelin.note.get").length;
  run(1);
  run(2);
  await waitFor(() => expect(runs).toHaveLength(2));
  await settle();
  expect(calls("zeppelin.note.get")).toHaveLength(reads + 1);
  read.resolve(note());
});

it("ignores an old read of the default after the user changed the default", async () => {
  const { handlers, note, choose, label, run, runs, update } = await openNote([{ text: "%sql\nselect 1" }]);
  await waitFor(() => expect(label().textContent).toBe("spark.sql"));
  const read = deferred<unknown>();
  const old = note();
  handlers["zeppelin.note.get"] = () => read.promise;
  run();
  await waitFor(() => expect(runs).toHaveLength(1));
  await settle();
  update("a", { status: "RUNNING" });
  update("a", NEW_RUN);
  handlers["zeppelin.note.get"] = note;
  await choose("Change Note Default", "hive");
  await waitFor(() => expect(label().textContent).toBe("hive.sql"));
  read.resolve(old);
  await settle();
  expect(label().textContent).toBe("hive.sql");
  expect(texts().filter(text => text.startsWith(DEFAULT_CHANGED))).toEqual([]);
});

it("reads the note one time for Run all without a live connection, and tells about the changed default", async () => {
  const { server, getByTitle, label, calls } = await openNote([{ text: "%sql\nselect 1" }], { live: false });
  fireEvent.click(label());
  await waitFor(() => expect(label().textContent).toBe("spark.sql"));
  const reads = calls("zeppelin.note.get").length;
  server.group = "hive";
  fireEvent.click(getByTitle("Run all"));
  await waitFor(() => expect(texts()).toContain(`${DEFAULT_CHANGED} The cell ran with hive.sql.`));
  expect(calls("zeppelin.note.runAll")).toHaveLength(1);
  expect(calls("zeppelin.note.get")).toHaveLength(reads + 1);
});

it.each(["Run cell 1", "Run all", "Run selected (1)"])("%s does not wait for a change of the default that the cell does not use", async action => {
  const { handlers, choose, calls, getByLabelText, getByTitle, getByText } = await openNote([{ text: "%hive.sql\nselect 1" }]);
  const change = deferred();
  handlers["zeppelin.live.defaultInterpreter"] = () => change.promise;
  fireEvent.click(getByLabelText("Select cell 1 for execution"));
  await choose("Change Note Default", "hive");
  fireEvent.click(action === "Run all" ? getByTitle(action) : action === "Run cell 1" ? getByLabelText(action) : getByText(action));
  await waitFor(() => expect(calls(action === "Run all" ? "zeppelin.note.runAll" : "zeppelin.paragraph.run")).toHaveLength(1));
  change.reject(new Error("no write access"));
});

it.each(["fails", "is too old", "has other cells"])("unlocks the cells of Run all when the first status answer %s", async problem => {
  const { server, handlers, note, label, getByTitle, calls } = await openNote([{ text: "%sql\nselect 1", ...OLD_RUN }, { text: "%sql\nselect 2", ...OLD_RUN }]);
  const ended = { id: "n", isRunning: false, paragraphs: server.cells.map(({ id, status }) => ({ id, status })) };
  const status = deferred<unknown>();
  const read = deferred<unknown>();
  handlers["zeppelin.note.jobs"] = () => status.promise;
  handlers["zeppelin.note.get"] = () => read.promise;
  fireEvent.click(getByTitle("Run all"));
  await waitFor(() => expect(calls("zeppelin.note.jobs")).toHaveLength(1));
  expect(label(1).disabled).toBe(true);
  handlers["zeppelin.note.jobs"] = () => ended;
  if (problem === "fails") status.reject(new Error("no answer"));
  if (problem === "has other cells") status.resolve({ ...ended, paragraphs: [] });
  if (problem === "is too old") {
    server.group = "hive";
    read.resolve(note());
    await waitFor(() => expect(label().textContent).toBe("hive.sql"));
    status.resolve(ended);
  }
  await waitFor(() => expect(label(1).disabled).toBe(false));
});

it("shows why the default cannot change while a cell runs", async () => {
  const { label, item } = await openNote([{ text: "%sql\nselect 1" }, { text: "%sql\nselect 2", status: "RUNNING" }]);
  fireEvent.click(label());
  expect((await item("Change Note Default")).title).toBe("Wait for the current run to finish before you change the default interpreter.");
});

it("keeps the result of a run in the catalog when the user changes the default later", async () => {
  const { label, choose, getByTitle, findByText, getByRole } = await openNote([
    { text: "%sql\nSHOW CATALOGS", ...OLD_RUN, results: { code: "SUCCESS", msg: [{ type: "TABLE", data: "catalog\nlake\n" }] } },
  ]);
  await waitFor(() => expect(label().textContent).toBe("spark.sql"));
  fireEvent.click(getByTitle("More"));
  fireEvent.click(await findByText("Data Explorer"));
  await waitFor(() => expect(getByRole("option", { name: "lake" })).toBeTruthy());
  await choose("Change Note Default", "hive");
  await waitFor(() => expect(label().textContent).toBe("hive.sql"));
  expect(getByRole("option", { name: "lake" })).toBeTruthy();
});

it("does not add a result to the catalog when the run used the new default of another client", async () => {
  const { server, handlers, note, label, run, runs, update, getByTitle, findByText, queryByRole, getByRole } =
    await openNote([{ text: "%sql\nSHOW CATALOGS" }]);
  await waitFor(() => expect(label().textContent).toBe("spark.sql"));
  fireEvent.click(getByTitle("More"));
  fireEvent.click(await findByText("Data Explorer"));
  const read = deferred<unknown>();
  handlers["zeppelin.note.get"] = () => read.promise;
  server.group = "hive";
  run();
  await waitFor(() => expect(runs).toHaveLength(1));
  update("a", { ...NEW_RUN, results: { code: "SUCCESS", msg: [{ type: "TABLE", data: "catalog\nlake\n" }] } });
  await waitFor(() => expect(getByRole("option", { name: "lake" })).toBeTruthy());
  read.resolve(note());
  await waitFor(() => expect(label().textContent).toBe("hive.sql"));
  expect(queryByRole("option", { name: "lake" })).toBeNull();
});

it("shows the default of another client in the open menu, and does not wait for it", async () => {
  const { server, handlers, note, label, item } = await openNote([{ text: "select 1" }]);
  await waitFor(() => expect(label().textContent).toBe("spark"));
  await settle();
  server.group = "hive";
  const read = deferred<unknown>();
  handlers["zeppelin.note.get"] = () => read.promise;
  fireEvent.click(label());
  await item("Note Default (spark)");
  read.resolve(note());
  await item("Note Default (hive)");
  expect(label().textContent).toBe("hive");
});

it("reads the default one time when another client starts a run", async () => {
  const { server, label, update, calls } = await openNote([{ text: "select 1", ...OLD_RUN }]);
  await waitFor(() => expect(label().textContent).toBe("spark"));
  await settle();
  const reads = calls("zeppelin.note.get").length;
  server.group = "hive";
  update("a", { status: "PENDING" });
  await waitFor(() => expect(label().textContent).toBe("hive"));
  update("a", { status: "RUNNING" });
  update("a", { status: "RUNNING" });
  update("a", NEW_RUN);
  await settle();
  expect(calls("zeppelin.note.get")).toHaveLength(reads + 1);
});

it("does not read the default when another client runs a cell with a full interpreter name", async () => {
  const { update, calls } = await openNote([{ text: "%hive.sql\nselect 1", ...OLD_RUN }]);
  await settle();
  const reads = calls("zeppelin.note.get").length;
  update("a", { status: "RUNNING" });
  await settle();
  expect(calls("zeppelin.note.get")).toHaveLength(reads);
});

it.each(["Run cell 1", "Run all", "Run selected (1)"])("does not read the default again for the events of %s", async action => {
  const { update, calls, getByLabelText, getByTitle, getByText } = await openNote([{ text: "select 1", ...OLD_RUN }]);
  await settle();
  const reads = calls("zeppelin.note.get").length;
  fireEvent.click(getByLabelText("Select cell 1 for execution"));
  fireEvent.click(action === "Run all" ? getByTitle(action) : action === "Run cell 1" ? getByLabelText(action) : getByText(action));
  await waitFor(() => expect(calls(action === "Run all" ? "zeppelin.note.runAll" : "zeppelin.paragraph.run")).toHaveLength(1));
  await settle();
  // Zeppelin can send the state from before the run after the app shows the run.
  for (const status of ["READY", "PENDING", "RUNNING"]) {
    update("a", { status });
    await settle();
  }
  expect(calls("zeppelin.note.get")).toHaveLength(reads + 1);
});

const TRAILING_READ_MS = 4500;

it("reads the default after the last run of another client, and not from a read that started before it", async () => {
  const { server, handlers, note, label, update, getByTitle, findByText, getByRole, queryByRole } =
    await openNote([{ text: "select 1", ...OLD_RUN }, { text: "%sql\nSHOW CATALOGS", ...OLD_RUN }]);
  await waitFor(() => expect(label().textContent).toBe("spark"));
  fireEvent.click(getByTitle("More"));
  fireEvent.click(await findByText("Data Explorer"));
  await settle();
  const old = note();
  const read = deferred<unknown>();
  handlers["zeppelin.note.get"] = () => read.promise;
  update("a", { status: "RUNNING" });
  await settle();
  handlers["zeppelin.note.get"] = note;
  server.group = "hive";
  update("b", { status: "RUNNING" });
  read.resolve(old);
  await settle();
  update("b", { ...NEW_RUN, results: { code: "SUCCESS", msg: [{ type: "TABLE", data: "catalog\nlake\n" }] } });
  await waitFor(() => expect(getByRole("option", { name: "lake" })).toBeTruthy());
  await waitFor(() => expect(label().textContent).toBe("hive"), { timeout: TRAILING_READ_MS });
  expect(queryByRole("option", { name: "lake" })).toBeNull();
});

it("reads the note at most two times for many runs of another client in a short time", async () => {
  const { update, calls } = await openNote([1, 2, 3].map(n => ({ text: `select ${n}`, ...OLD_RUN })));
  await settle();
  const reads = calls("zeppelin.note.get").length;
  for (const id of ["a", "b", "c"]) {
    update(id, { status: "RUNNING" });
    await settle();
  }
  expect(calls("zeppelin.note.get")).toHaveLength(reads + 1);
  await waitFor(() => expect(calls("zeppelin.note.get")).toHaveLength(reads + 2), { timeout: TRAILING_READ_MS });
});

it("does not read the note for a run of another client after the view closed", async () => {
  const { update, calls, unmount } = await openNote([{ text: "select 1", ...OLD_RUN }, { text: "select 2", ...OLD_RUN }]);
  await settle();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    update("a", { status: "RUNNING" });
    update("b", { status: "RUNNING" });
    const reads = calls("zeppelin.note.get").length;
    unmount();
    await vi.advanceTimersByTimeAsync(TRAILING_READ_MS);
    expect(calls("zeppelin.note.get")).toHaveLength(reads);
  } finally {
    vi.useRealTimers();
  }
});

it("does not start a read for the runs of another client while a slow read is open", async () => {
  const { server, handlers, note, label, update, calls } =
    await openNote([1, 2, 3].map(n => ({ text: `select ${n}`, ...OLD_RUN })));
  await waitFor(() => expect(label().textContent).toBe("spark"));
  await settle();
  const reads = calls("zeppelin.note.get").length;
  const old = note();
  const read = deferred<unknown>();
  handlers["zeppelin.note.get"] = () => read.promise;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  try {
    for (const id of ["a", "b", "c"]) {
      update(id, { status: "RUNNING" });
      await vi.advanceTimersByTimeAsync(TRAILING_READ_MS);
    }
    expect(calls("zeppelin.note.get")).toHaveLength(reads + 1);
    handlers["zeppelin.note.get"] = note;
    server.group = "hive";
    read.resolve(old);
    await vi.advanceTimersByTimeAsync(TRAILING_READ_MS);
    expect(calls("zeppelin.note.get")).toHaveLength(reads + 2);
    expect(label().textContent).toBe("hive");
  } finally {
    vi.useRealTimers();
  }
});
