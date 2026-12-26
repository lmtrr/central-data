// @vitest-environment jsdom
import { LSPPlugin } from "@codemirror/lsp-client";
import { acceptCompletion, CompletionContext, type CompletionSource, currentCompletions, selectedCompletion } from "@codemirror/autocomplete";
import { EditorView } from "@codemirror/view";
import { createRoot } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { dialogRequest, resolveDialog, type PromptOptions } from "../dialogs";
import { stopServer } from "../lsp/service";
import { notebookIntelligence } from "./intelligence";
import { serverMenu } from "./serverSetup";
import { baseExtensions, languageExtension } from "../editor/kit";
import { parsedState } from "../test-editor";

const ipc = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: ipc, Channel: class {} }));

const cellAccess = { live: () => null, write: vi.fn(), reveal: vi.fn() };

afterEach(async () => {
  await stopServer("python");
  ipc.mockReset();
});

function mockServer() {
  let receive: (message: string) => void;
  const opened = vi.fn();
  const closed = vi.fn();
  ipc.mockImplementation(async (command, args) => {
    if (command === "lsp_status") return { installed: true, workspace: "file:///workspace" };
    if (command === "lsp_start") {
      receive = args.onMessage.onmessage;
      return 1;
    }
    if (command !== "lsp_send") return;
    const { method, id, params } = JSON.parse(args.message);
    if (method === "initialize") {
      receive(JSON.stringify({ jsonrpc: "2.0", id, result: { capabilities: {
        textDocumentSync: 2, documentRangeFormattingProvider: true, inlayHintProvider: true,
      } } }));
    }
    if (method === "textDocument/inlayHint") {
      receive(JSON.stringify({ jsonrpc: "2.0", id, result: [{ position: params.range.start, label: ": int" }] }));
    }
    if (method === "textDocument/rangeFormatting") {
      receive(JSON.stringify({ jsonrpc: "2.0", id, result: [{ range: params.range, newText: "print( total )" }] }));
    }
    if (method === "textDocument/didOpen") opened(params.textDocument);
    if (method === "textDocument/didClose") closed(params.textDocument.uri);
  });
  return { opened, closed };
}

it("does not suggest a dropped table from an older description", async () => {
  const doc = "%spark.sql\nSELECT * FROM db.";
  const result = (id: string, sql: string, data: string) => ({
    id, status: "FINISHED", text: `%spark.sql ${sql}`, results: { msg: [{ type: "TABLE", data }] },
  });
  const note = { id: "n", name: "Test", paragraphs: [
    result("d", "DESCRIBE db.old", "col_name\tdata_type\nid\tint"),
    result("s", "SHOW TABLES IN db", "namespace\ttableName\tisTemporary\ndb\tcurrent_table\tfalse"),
    { id: "query", text: doc },
  ] };
  const { editor, dispose } = createRoot(dispose => ({
    editor: notebookIntelligence({ ...cellAccess, key: "note:local:n", note: () => note }).editor("query"), dispose,
  }));
  try {
    const state = parsedState(doc, [await languageExtension("spark.sql"), editor.extensions()]);
    const sources = state.languageDataAt<CompletionSource>("autocomplete", doc.length);
    const answers = await Promise.all(sources.map(s => s(new CompletionContext(state, doc.length, false))));
    const labels = answers.flatMap(a => a?.options.map(o => o.label) ?? []);
    expect(labels).toContain("current_table");
    expect(labels).not.toContain("old");
  } finally { dispose(); }
});

it("keeps the columns of a table that a cell creates with different letter case", async () => {
  const doc = "%spark.sql\nSELECT o.";
  const text = `${doc} FROM db.orders o`;
  const note = { id: "n", name: "Test", paragraphs: [
    { id: "d", status: "FINISHED", text: "%spark.sql DESCRIBE db.orders",
      results: { msg: [{ type: "TABLE", data: "col_name\tdata_type\namount\tint" }] } },
    { id: "c", text: "%spark.sql CREATE TABLE IF NOT EXISTS DB.Orders (amount int)" },
    { id: "query", text },
  ] };
  const { editor, dispose } = createRoot(dispose => ({
    editor: notebookIntelligence({ ...cellAccess, key: "note:local:n", note: () => note }).editor("query"), dispose,
  }));
  try {
    const state = parsedState(text, [await languageExtension("spark.sql"), editor.extensions()]);
    const sources = state.languageDataAt<CompletionSource>("autocomplete", doc.length);
    const answers = await Promise.all(sources.map(s => s(new CompletionContext(state, doc.length, false))));
    expect(answers.flatMap(a => a?.options ?? [])).toContainEqual(expect.objectContaining({ label: "amount", detail: "o" }));
  } finally { dispose(); }
});

it("uses a saved Spark workspace to insert a join condition without a server request", async () => {
  const doc = "%spark.sql\nSELECT * FROM db.orders o JOIN db.people p ON";
  const note = { id: "n", name: "Example", paragraphs: [{ id: "query", text: doc }] };
  const metadata = ["orders", "people"].map(id => ({
    id, status: "FINISHED", text: `%spark.sql DESCRIBE db.${id}`,
    results: { msg: [{ type: "TABLE", data: "col_name\tdata_type\nperson_id\tbigint" }] },
  }));
  const key = "note:local:n";
  createRoot(dispose => {
    const tools = notebookIntelligence({ ...cellAccess, key, note: () => ({ ...note, paragraphs: metadata }) });
    tools.workspace.save();
    dispose();
  });
  const { tools, editor, dispose } = createRoot(dispose => {
    const tools = notebookIntelligence({ ...cellAccess, key, note: () => note });
    return { tools, editor: tools.editor("query"), dispose };
  });
  const view = new EditorView({ doc, selection: { anchor: doc.length }, parent: document.body,
    extensions: [await languageExtension("spark.sql"), editor.extensions(), baseExtensions] });
  try {
    view.focus();
    view.dispatch({ ...view.state.replaceSelection(" "), userEvent: "input.type" });
    await vi.waitFor(() => expect(currentCompletions(view.state).some(c => c.detail === "Same column name")).toBe(true));
    expect(selectedCompletion(view.state)?.label).toBe("o.person_id = p.person_id");
    await vi.waitFor(() => expect(acceptCompletion(view)).toBe(true));
    expect(view.state.doc.toString()).toBe(doc + " o.`person_id` = p.`person_id`");
    expect(ipc).not.toHaveBeenCalled();
  } finally {
    view.destroy();
    tools.workspace.clear();
    dispose();
  }
});

function mount() {
  const note = { id: "n", name: "Example", defaultInterpreterGroup: "python", paragraphs: [
    { id: "a", text: "total = 5" }, { id: "b", text: "%sql\nSELECT 1" }, { id: "c", text: "%pyspark\nprint(total)" },
  ] };
  return createRoot(dispose => {
    const tools = notebookIntelligence({ ...cellAccess, key: "n", note: () => note });
    return { editor: tools.editor("c"), dispose, menu: serverMenu };
  });
}

it("recovers one crash with current cells and does not loop after the next crash", async () => {
  const { opened } = mockServer();
  const { editor, dispose } = mount();
  editor.focus();
  await vi.waitFor(() => expect(opened).toHaveBeenCalledOnce());
  const exit = () => ipc.mock.calls.filter(([method]) => method === "lsp_start").at(-1)![1].onMessage
    .onmessage(JSON.stringify({ method: "$/serverExit" }));
  vi.useFakeTimers();
  try {
    exit();
    await vi.advanceTimersByTimeAsync(31000);
    expect(opened).toHaveBeenCalledTimes(2);
    expect(opened.mock.calls[1][0].text).toContain("print(total)");
    exit();
    await vi.advanceTimersByTimeAsync(61000);
    expect(opened).toHaveBeenCalledTimes(2);
  } finally { vi.useRealTimers(); dispose(); }
});

it("cancels the pending crash retry when the last notebook closes", async () => {
  const { opened } = mockServer();
  const { editor, dispose } = mount();
  editor.focus();
  await vi.waitFor(() => expect(opened).toHaveBeenCalledOnce());
  vi.useFakeTimers();
  try {
    ipc.mock.calls.find(([method]) => method === "lsp_start")![1].onMessage.onmessage(JSON.stringify({ method: "$/serverExit" }));
    dispose();
    await vi.advanceTimersByTimeAsync(31000);
    expect(opened).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});

it("starts Python on focus and sends one document with only the Python cells", async () => {
  const { opened, closed } = mockServer();
  const { editor, dispose } = mount();
  expect(ipc).not.toHaveBeenCalled();
  editor.focus();
  await vi.waitFor(() => expect(opened).toHaveBeenCalledOnce());
  expect(opened.mock.calls[0][0].text).toMatch(/total = 5\n\nprint\(total\)$/);
  const view = new EditorView({ doc: "%pyspark\nprint(total)", extensions: editor.extensions() });
  try {
    await Promise.resolve();
    expect(LSPPlugin.get(view)?.uri).toBe("cell:n/c.py");
  } finally {
    view.destroy();
    dispose();
  }
  await vi.waitFor(() => expect(closed).toHaveBeenCalledWith("file:///workspace/n.py"));
});

it("renders hints without changing text and limits formatting to code after the directive", async () => {
  const { opened } = mockServer();
  const { editor, dispose } = mount();
  editor.focus();
  await vi.waitFor(() => expect(opened).toHaveBeenCalledOnce());
  const doc = "%pyspark\nprint(total)";
  const view = new EditorView({ doc, parent: document.body, extensions: editor.extensions() });
  const press = (key: string) => view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", {
    key, altKey: true, ctrlKey: true, bubbles: true, cancelable: true,
  }));
  try {
    press("h");
    await vi.waitFor(() => expect(view.dom.querySelector(".cell-hint")?.textContent).toBe(": int"));
    expect(view.state.doc.toString()).toBe(doc);
    press("l");
    await vi.waitFor(() => expect(view.state.doc.toString()).toBe("%pyspark\nprint( total )"));
    expect(view.dom.querySelector(".cell-hint")).toBeNull();
  } finally {
    view.destroy();
    dispose();
  }
});

it("restarts the shared server and reconnects the current notebook", async () => {
  const { opened } = mockServer();
  const { editor, menu, dispose } = mount();
  try {
    editor.focus();
    await vi.waitFor(() => expect(opened).toHaveBeenCalledOnce());
    expect(menu()[0].label).toContain("Active");
    menu()[0].onClick();
    await vi.waitFor(() => expect(opened).toHaveBeenCalledTimes(2));
    expect(ipc.mock.calls.filter(([cmd]) => cmd === "lsp_stop")).toHaveLength(1);
  } finally {
    dispose();
  }
});

it("refuses a text that is not a Spark 3 or 4 release", () => {
  const { menu, dispose } = mount();
  try {
    menu().find(item => item.label.startsWith("Spark Version"))!.onClick();
    const { problem, initialValue } = dialogRequest() as PromptOptions;
    for (const value of ["", "3.5", "2.4.8"]) expect(problem!(value)).toBe("Enter a Spark release such as 3.5.5.");
    for (const value of ["4.0.1", initialValue!]) expect(problem!(value)).toBeNull();
  } finally {
    resolveDialog(null);
    dispose();
  }
});

it("starts the replacement server with the selected Spark release", async () => {
  const { opened } = mockServer();
  const { editor, menu, dispose } = mount();
  try {
    editor.focus();
    await vi.waitFor(() => expect(opened).toHaveBeenCalledOnce());
    menu().find(item => item.label.startsWith("Spark Version"))!.onClick();
    resolveDialog("3.5.5");
    await vi.waitFor(() => expect(opened).toHaveBeenCalledTimes(2));
    expect(ipc.mock.calls.filter(([cmd]) => cmd === "lsp_start").at(-1)?.[1].version).toBe("3.5.5");
  } finally {
    dispose();
  }
});
