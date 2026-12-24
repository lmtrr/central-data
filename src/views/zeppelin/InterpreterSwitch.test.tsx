// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { cleanup, fireEvent, render, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import DialogHost from "../../components/DialogHost";
import type { Connection } from "../../connections/types";
import { resolveDialog } from "../../dialogs";
import { clearMessages, messages } from "../../status";
import { queryClient } from "../spark/query";
import ZeppelinView from "./ZeppelinView";

const api = vi.hoisted(() => vi.fn());
vi.mock("../../sidecar", () => ({ callSidecar: api }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

afterEach(() => { cleanup(); resolveDialog(null); clearMessages(); queryClient.clear(); localStorage.clear(); api.mockReset(); });

const connection = { id: "local", name: "Test", type: "zeppelin", url: "http://localhost" } as Connection;
const GROUPS = [
  { id: "spark", name: "spark", interpreters: ["spark", "sql", "pyspark"] },
  { id: "flink", name: "flink", interpreters: ["flink", "ssql"] },
  { id: "2ABC", name: "hive", interpreters: ["sql"] },
];

async function openNote(text: string, cell: object = {}, { live = true, ready = ".cm-content" } = {}) {
  const server = { text, group: "spark" };
  const runs: string[] = [];
  api.mockImplementation(async (method, params) => {
    if (method === "zeppelin.note.get") {
      return { id: "n", name: "Test", defaultInterpreterGroup: server.group, paragraphs: [{ id: "a", ...cell, text: server.text }] };
    }
    if (method === "zeppelin.live.open") return live ? { sessionId: "s" } : null;
    if (method === "zeppelin.interpreters") return GROUPS.map(({ interpreters, ...group }) => ({ ...group, interpreterGroup: interpreters.map(name => ({ name })) }));
    if (method === "zeppelin.live.interpreters") return GROUPS;
    if (method === "zeppelin.live.defaultInterpreter") server.group = params.group;
    if (method === "zeppelin.paragraph.update") { server.text = params.text; return { saved: true }; }
    if (method === "zeppelin.paragraph.run") runs.push(server.text);
    return null;
  });
  const ui = render(() => <><ZeppelinView conn={connection} noteId="n" tabKey="test:n" /><DialogHost /></>);
  await waitFor(() => expect(ui.container.querySelector(ready)).toBeTruthy());
  const label = () => ui.container.querySelector<HTMLButtonElement>("button.run-interpreter")!;
  const editor = () => EditorView.findFromDOM(ui.container.querySelector<HTMLElement>(".cm-content")!)!;
  const choose = async (...path: string[]) => {
    fireEvent.click(label());
    for (const name of path) fireEvent.click(await ui.findByText(name, { selector: ".popup .item" }));
  };
  const restart = () => {
    fireEvent.click(ui.container.querySelector(".para-menu-btn")!);
    fireEvent.click(ui.getByText("Restart Interpreter…"));
  };
  const restarts = () => api.mock.calls.filter(([method]) => method === "zeppelin.interpreter.restart").map(([, params]) => params);
  return { ...ui, server, runs, label, editor, choose, restart, restarts };
}

it.each([
  ["%sql\nselect 1", "spark.sql"],
  ["%hive\nselect 1", "hive"],
  ["%flink.ssql\nselect 1", "flink.ssql"],
  ["val x = 1", "spark"],
])("shows the interpreter that the server uses for %j", async (text, name) => {
  const { label } = await openNote(text);
  await waitFor(() => expect(label().textContent).toBe(name));
});

it.each([
  ["%sql\nselect 1", ["hive.sql"], "%hive.sql\nselect 1"],
  ["%spark.sql(limit=10) select 1", ["hive.sql"], "%hive.sql(limit=10) select 1"],
  ["select 1", ["hive.sql"], "%hive.sql\nselect 1"],
  ["%sql\nselect 1", ["flink", "flink.ssql"], "%flink.ssql\nselect 1"],
])("switches %j with the menu path %j and runs it with the chosen interpreter", async (before, path, after) => {
  const { choose, editor, runs, getByLabelText } = await openNote(before);
  await choose(...path);
  await waitFor(() => expect(editor().state.doc.toString()).toBe(after));
  fireEvent.click(getByLabelText("Run cell 1"));
  await waitFor(() => expect(runs).toEqual([after]));
});

it.each([
  ["%hive.sql\nselect 1", "select 1"],
  ["%flink.flink\n%matplotlib inline", "%spark\n%matplotlib inline"],
  ["%flink.flink(type=run)", "%spark(type=run)"],
])("changes %j to %j when the user chooses the note default", async (before, after) => {
  const { choose, editor } = await openNote(before);
  await choose("Note Default (spark)");
  await waitFor(() => expect(editor().state.doc.toString()).toBe(after));
});

it("checks only the group that contains the current interpreter", async () => {
  const { label, findByRole, getByRole } = await openNote("%sql\nselect 1");
  fireEvent.click(label());
  expect((await findByRole("menuitemcheckbox", { name: "spark" })).getAttribute("aria-checked")).toBe("true");
  expect(getByRole("menuitemcheckbox", { name: "flink" }).getAttribute("aria-checked")).toBe("false");
});

it("changes the default interpreter of the note", async () => {
  const { choose, label } = await openNote("%sql\nselect 1");
  await choose("Change Note Default", "hive");
  expect(api).toHaveBeenCalledWith("zeppelin.live.defaultInterpreter", expect.objectContaining({ group: "hive" }), "local");
  await waitFor(() => expect(label().textContent).toBe("hive.sql"));
});

it("does not let the user switch the interpreter of a running cell", async () => {
  const { label } = await openNote("%sql\nselect 1", { status: "RUNNING" });
  expect(label().disabled).toBe(true);
});

it("switches a collapsed cell and keeps it collapsed", async () => {
  const collapsed = { config: { editorHide: true, tableHide: true } };
  const { choose, container, server } = await openNote("%sql\nselect 1", collapsed, { ready: ".run-interpreter" });
  await choose("hive.sql");
  await waitFor(() => expect(server.text).toBe("%hive.sql\nselect 1"));
  expect(container.querySelector(".pcollapsed-row")).toBeTruthy();
});

it("switches without a live connection, but does not change the note default", async () => {
  const { choose, editor, label, findByText } = await openNote("%sql\nselect 1", {}, { live: false });
  fireEvent.click(label());
  const item = await findByText("Change Note Default", { selector: ".popup .item" });
  expect(item.getAttribute("aria-disabled")).toBe("true");
  fireEvent.keyDown(window, { key: "Escape" });
  await choose("hive.sql");
  await waitFor(() => expect(editor().state.doc.toString()).toBe("%hive.sql\nselect 1"));
});

it("keeps the cursor in the code and undoes the switch in one step", async () => {
  const { choose, editor } = await openNote("%sql\nselect 1");
  editor().dispatch({ selection: { anchor: 11 } });
  await choose("hive.sql");
  await waitFor(() => expect(editor().state.selection.main).toMatchObject({ anchor: 16, head: 16 }));
  undo(editor());
  expect(editor().state.doc.toString()).toBe("%sql\nselect 1");
});

it.each([
  ["%hive.sql\nselect 1", "hive", "2ABC"],
  ["%sql\nselect 1", "spark", "spark"],
  ["val x = 1", "spark", "spark"],
])("asks, then restarts the interpreter that runs %j", async (text, name, settingId) => {
  const { restart, restarts, findByRole, getByText } = await openNote(text);
  restart();
  expect((await findByRole("alertdialog")).textContent).toContain(`Restart the interpreter "${name}"?`);
  expect(restarts()).toEqual([]);
  fireEvent.click(getByText("Restart"));
  await waitFor(() => expect(restarts()).toMatchObject([{ settingId, noteId: "n" }]));
});

it("restarts the new default interpreter that another client set", async () => {
  const { server, label, restart, findByRole } = await openNote("%sql\nselect 1");
  await waitFor(() => expect(label().textContent).toBe("spark.sql"));
  server.group = "hive";
  restart();
  expect((await findByRole("alertdialog")).textContent).toContain('Restart the interpreter "hive"?');
});

it("waits for a change of the default before it asks for the restart", async () => {
  const { server, label, choose, restart, findByRole, queryByRole } = await openNote("%sql\nselect 1");
  await waitFor(() => expect(label().textContent).toBe("spark.sql"));
  const change = Promise.withResolvers<null>();
  const original = api.getMockImplementation()!;
  api.mockImplementation((method, params) => method === "zeppelin.live.defaultInterpreter" ? change.promise : original(method, params));
  await choose("Change Note Default", "hive");
  restart();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(queryByRole("alertdialog")).toBeNull();
  server.group = "hive";
  change.resolve(null);
  expect((await findByRole("alertdialog")).textContent).toContain('Restart the interpreter "hive"?');
});

it("does not restart the interpreter without a yes", async () => {
  const { restart, restarts, findByRole, queryByRole } = await openNote("%hive\nselect 1");
  restart();
  fireEvent.keyDown(await findByRole("alertdialog"), { key: "Escape" });
  await waitFor(() => expect(queryByRole("alertdialog")).toBeNull());
  expect(restarts()).toEqual([]);
});

it("names the interpreter that the server does not have", async () => {
  const { restart, restarts, queryByRole } = await openNote("%nosuch\nselect 1");
  restart();
  await waitFor(() => expect(messages().map(m => m.text)).toEqual([expect.stringContaining('"nosuch"')]));
  expect(queryByRole("alertdialog")).toBeNull();
  expect(restarts()).toEqual([]);
});
