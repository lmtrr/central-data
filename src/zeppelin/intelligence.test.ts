// @vitest-environment jsdom
import { LSPPlugin } from "@codemirror/lsp-client";
import { EditorView } from "@codemirror/view";
import { createRoot } from "solid-js";
import { expect, it, vi } from "vitest";
import { notebookIntelligence } from "./intelligence";

const ipc = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: ipc, Channel: class {} }));

it("starts Python on focus and sends one document with only the Python cells", async () => {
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
      receive(JSON.stringify({ jsonrpc: "2.0", id, result: { capabilities: { textDocumentSync: 2 } } }));
    }
    if (method === "textDocument/didOpen") opened(params.textDocument);
    if (method === "textDocument/didClose") closed(params.textDocument.uri);
  });
  const note = { id: "n", name: "Example", defaultInterpreterGroup: "python", paragraphs: [
    { id: "a", text: "total = 5" }, { id: "b", text: "%sql\nSELECT 1" }, { id: "c", text: "%pyspark\nprint(total)" },
  ] };
  const { editor, dispose } = createRoot(dispose => {
    const tools = notebookIntelligence("n", () => note, () => null, vi.fn(), vi.fn());
    return { editor: tools.editor("c"), dispose };
  });
  expect(ipc).not.toHaveBeenCalled();
  editor.focus();
  await vi.waitFor(() => expect(opened).toHaveBeenCalledOnce());
  expect(opened.mock.calls[0][0].text).toMatch(/total = 5\n\nprint\(total\)$/);
  const view = new EditorView({ doc: note.paragraphs[2].text, extensions: editor.extensions() });
  try {
    await Promise.resolve();
    expect(LSPPlugin.get(view)?.uri).toBe("cell:n/c.py");
  } finally {
    view.destroy();
    dispose();
  }
  await vi.waitFor(() => expect(closed).toHaveBeenCalledWith("file:///workspace/n.py"));
});
