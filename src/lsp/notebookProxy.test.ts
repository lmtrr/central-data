import { describe, expect, it, vi } from "vitest";
import type { Transport } from "@codemirror/lsp-client";
import { NotebookProxy } from "./notebookProxy";
import type { NotebookLanguage } from "./noteDocument";
import { singleEdit } from "./positions";

type Json = Record<string, any>;

const PRELUDE = "import spark\nspark = make()";
const NOTE_URI = "file:///ws/note_1.py";

function setup(language: Partial<NotebookLanguage> = {}) {
  const toServer: Json[] = [];
  const toClient: Json[] = [];
  let serverHandler: (message: string) => void = () => {};
  const server: Transport = {
    send: (message) => { toServer.push(JSON.parse(message)); },
    subscribe: (handler) => { serverHandler = handler; },
    unsubscribe: () => {},
  };
  const proxy = new NotebookProxy(server, {
    languageId: "python", fileExtension: "py", prelude: PRELUDE, settings: () => null, ...language,
  }, "file:///ws");
  proxy.transport.subscribe((message) => { toClient.push(JSON.parse(message)); });
  const client = (message: Json) => proxy.transport.send(JSON.stringify({ jsonrpc: "2.0", ...message }));
  const fromServer = (message: Json) => serverHandler(JSON.stringify({ jsonrpc: "2.0", ...message }));
  const start = (sync: unknown = 2) => {
    client({ id: 0, method: "initialize", params: {} });
    fromServer({ id: 0, result: { capabilities: { textDocumentSync: sync, documentFormattingProvider: true, hoverProvider: true } } });
    client({ method: "initialized", params: {} });
  };
  const lastToServer = (method: string) => toServer.findLast((m) => m.method === method)!;
  return { proxy, client, fromServer, start, toServer, toClient, lastToServer };
}

const CELLS = [
  { id: "a", text: "%pyspark\ndf = spark.range(3)" },
  { id: "b", text: "%pyspark df.sel\nprint(df)" },
];

function applyEdit(text: string, change: Json): string {
  if (!change.range) return change.text;
  const offset = (p: { line: number; character: number }) =>
    text.split("\n").slice(0, p.line).reduce((sum, line) => sum + line.length + 1, 0) + p.character;
  return text.slice(0, offset(change.range.start)) + change.text + text.slice(offset(change.range.end));
}

describe("notebook LSP proxy", () => {
  it("rejects the whole format when one edit touches another cell", () => {
    const { proxy, client, start, fromServer, toClient } = setup();
    proxy.setCells("note:1", CELLS);
    start();
    client({ id: 3, method: "textDocument/rangeFormatting", params: { textDocument: { uri: proxy.cellUri("note:1", "a") } } });
    const edit = (line: number) => ({ range: { start: { line, character: 0 }, end: { line, character: 1 } }, newText: "x" });
    fromServer({ id: 3, result: [edit(3), edit(4)] });
    expect(toClient.at(-1)?.result).toEqual([]);
  });

  it("maps hints to the requested cell and ignores stale responses", () => {
    const { proxy, client, start, fromServer, toClient } = setup();
    proxy.setCells("note:1", CELLS);
    start();
    const params = { textDocument: { uri: proxy.cellUri("note:1", "b") } };
    const result = [3, 4].map(line => ({ position: { line, character: 2 }, label: ": DataFrame" }));
    client({ id: 3, method: "textDocument/inlayHint", params });
    fromServer({ id: 3, result });
    expect(toClient.at(-1)?.result).toEqual([{ position: { line: 0, character: 11 }, label: ": DataFrame" }]);
    client({ id: 4, method: "textDocument/inlayHint", params });
    proxy.setCells("note:1", [CELLS[1]]);
    fromServer({ id: 4, result });
    expect(toClient.at(-1)?.result).toEqual([]);
  });

  it("opens one document for a note: the prelude, then the code of each cell without the directive", () => {
    const { proxy, start, toServer, lastToServer } = setup();
    proxy.setCells("note:1", CELLS);
    expect(toServer).toEqual([]);
    start();
    expect(lastToServer("textDocument/didOpen").params.textDocument).toEqual({
      uri: NOTE_URI, languageId: "python", version: 1,
      text: "import spark\nspark = make()\n\ndf = spark.range(3)\ndf.sel\nprint(df)",
    });
  });

  it("sends an edit of a cell as one incremental change of the note document", () => {
    const { proxy, client, start, lastToServer } = setup();
    proxy.setCells("note:1", CELLS);
    start();
    const before = lastToServer("textDocument/didOpen").params.textDocument.text as string;
    client({ method: "textDocument/didChange", params: {
      textDocument: { uri: proxy.cellUri("note:1", "a"), version: 2 },
      contentChanges: [{ text: "%pyspark\ndf = spark.range(30)\ndf.cache()" }],
    } });
    const change = lastToServer("textDocument/didChange").params;
    expect(change.textDocument).toEqual({ uri: NOTE_URI, version: 2 });
    expect(change.contentChanges).toHaveLength(1);
    expect(change.contentChanges[0].range).toBeDefined();
    expect(applyEdit(before, change.contentChanges[0]))
      .toBe("import spark\nspark = make()\n\ndf = spark.range(30)\ndf.cache()\ndf.sel\nprint(df)");
  });

  it("sends the full text when the server has no incremental sync", () => {
    const { proxy, start, lastToServer } = setup();
    proxy.setCells("note:1", CELLS);
    start(1);
    proxy.setCells("note:1", [CELLS[1]]);
    expect(lastToServer("textDocument/didChange").params.contentChanges)
      .toEqual([{ text: "import spark\nspark = make()\ndf.sel\nprint(df)" }]);
  });

  it("keeps the text of an open editor when the note gives an older text", () => {
    const { proxy, client, start, lastToServer } = setup();
    start();
    client({ method: "textDocument/didOpen", params: { textDocument: { uri: proxy.cellUri("note:1", "a"), text: "%pyspark\nnewer = 1" } } });
    proxy.setCells("note:1", [CELLS[0]]);
    expect(lastToServer("textDocument/didOpen").params.textDocument.text).toBe("import spark\nspark = make()\n\nnewer = 1");
  });

  it("moves the position of a request into the note document, and the ranges of the answer back", () => {
    const { proxy, client, fromServer, start, toClient, lastToServer } = setup();
    proxy.setCells("note:1", CELLS);
    start();
    // The cursor is after `%pyspark df.sel`. The directive takes 9 characters of that line.
    client({ id: 7, method: "textDocument/completion", params: {
      textDocument: { uri: proxy.cellUri("note:1", "b") }, position: { line: 0, character: 15 },
    } });
    expect(lastToServer("textDocument/completion").params).toEqual({
      textDocument: { uri: NOTE_URI }, position: { line: 4, character: 6 },
    });
    fromServer({ id: 7, result: { isIncomplete: false, items: [{
      label: "select", textEdit: { range: { start: { line: 4, character: 3 }, end: { line: 4, character: 6 } }, newText: "select" },
    }] } });
    expect(toClient.at(-1)).toMatchObject({ id: 7, result: { items: [{
      label: "select", textEdit: { range: { start: { line: 0, character: 12 }, end: { line: 0, character: 15 } }, newText: "select" },
    }] } });
  });

  it("gives each cell its own diagnostics, and drops the diagnostics of the prelude and the hidden ones", () => {
    const { proxy, fromServer, start, toClient } = setup({ hidesDiagnostic: (message) => message.includes("already defined") });
    proxy.setCells("note:1", CELLS);
    start();
    const at = (line: number, from: number, to: number) => ({ start: { line, character: from }, end: { line, character: to } });
    fromServer({ method: "textDocument/publishDiagnostics", params: { uri: NOTE_URI, version: 1, diagnostics: [
      { range: at(0, 0, 6), message: "in the prelude" },
      { range: at(3, 5, 10), message: "in cell a" },
      { range: at(5, 0, 5), message: "in cell b" },
      { range: at(5, 6, 8), message: "df is already defined" },
    ] } });
    const published = toClient.filter((m) => m.method === "textDocument/publishDiagnostics").map((m) => m.params);
    expect(published).toEqual([
      { uri: proxy.cellUri("note:1", "a"), diagnostics: [{ range: at(1, 5, 10), message: "in cell a" }] },
      { uri: proxy.cellUri("note:1", "b"), diagnostics: [{ range: at(1, 0, 5), message: "in cell b" }] },
    ]);
  });

  it("does not move cached errors to another cell when lines shift", async () => {
    const { proxy, client, fromServer, start, toClient } = setup();
    proxy.setCells("note:1", CELLS);
    start();
    fromServer({ method: "textDocument/publishDiagnostics", params: { uri: NOTE_URI, version: 1, diagnostics: [
      { range: { start: { line: 5, character: 0 }, end: { line: 5, character: 2 } }, message: "old" },
    ] } });
    const text = CELLS[0].text + "\nmore\nlines";
    proxy.setCells("note:1", [{ id: "a", text }, CELLS[1]]);
    client({ method: "textDocument/didOpen", params: { textDocument: { uri: proxy.cellUri("note:1", "a"), text } } });
    await Promise.resolve();
    expect(toClient.at(-1)?.params.diagnostics).toEqual([]);
  });

  it("gives the stored diagnostics to a cell that opens later", async () => {
    const { proxy, client, fromServer, start, toClient } = setup();
    proxy.setCells("note:1", CELLS);
    start();
    fromServer({ method: "textDocument/publishDiagnostics", params: { uri: NOTE_URI, diagnostics: [
      { range: { start: { line: 3, character: 0 }, end: { line: 3, character: 2 } }, message: "in cell a" },
    ] } });
    toClient.length = 0;
    client({ method: "textDocument/didOpen", params: { textDocument: { uri: proxy.cellUri("note:1", "a"), text: CELLS[0].text } } });
    await Promise.resolve();
    expect(toClient).toMatchObject([{ method: "textDocument/publishDiagnostics", params: {
      uri: proxy.cellUri("note:1", "a"), diagnostics: [{ message: "in cell a", range: { start: { line: 1, character: 0 } } }],
    } }]);
  });

  it("turns a definition in a different cell into the URI of that cell", () => {
    const { proxy, client, fromServer, start, toClient } = setup();
    proxy.setCells("note:1", CELLS);
    start();
    client({ id: 8, method: "textDocument/definition", params: {
      textDocument: { uri: proxy.cellUri("note:1", "b") }, position: { line: 1, character: 7 },
    } });
    const range = { start: { line: 3, character: 0 }, end: { line: 3, character: 2 } };
    fromServer({ id: 8, result: [{ uri: NOTE_URI, range }, { uri: NOTE_URI, range: { start: { line: 1, character: 0 }, end: { line: 1, character: 5 } } }] });
    expect(toClient.at(-1)!.result).toEqual([{
      uri: proxy.cellUri("note:1", "a"), range: { start: { line: 1, character: 0 }, end: { line: 1, character: 2 } },
    }]);
  });

  it("does not paste an auto-import from the prelude before the interpreter directive", () => {
    const { proxy, client, fromServer, start, toClient } = setup();
    proxy.setCells("note:1", CELLS);
    start();
    client({ id: 5, method: "textDocument/completion", params: {
      textDocument: { uri: proxy.cellUri("note:1", "b") }, position: { line: 1, character: 2 },
    } });
    const startPos = { line: 0, character: 0 };
    const edit = { range: { start: startPos, end: startPos }, newText: "import x\n" };
    fromServer({ id: 5, result: [{ label: "x", additionalTextEdits: [edit] }] });
    expect(toClient.at(-1)!.result[0].additionalTextEdits).toEqual([]);
  });

  it("rejects a rename when a cell moved while the server was working", () => {
    const { proxy, client, fromServer, start, toClient } = setup();
    proxy.setCells("note:1", CELLS);
    start();
    client({ id: 6, method: "textDocument/rename", params: {
      textDocument: { uri: proxy.cellUri("note:1", "a") }, position: { line: 1, character: 1 }, newName: "rows",
    } });
    proxy.setCells("note:1", [...CELLS].reverse());
    fromServer({ id: 6, result: { changes: {} } });
    expect(toClient.at(-1)!.error.code).toBe(-32801);
  });

  it.each([
    ["another cell", NOTE_URI, 3, 4, 1],
    ["the prelude", NOTE_URI, 0, 0, 2],
    ["an invalid column", NOTE_URI, 3, 3, 300],
    ["another file", "file:///ws/external.py", 3, 3, 2],
    ["a reversed range", NOTE_URI, 3, 3, 0],
  ] as const)("rejects the entire rename when one edit reaches %s", (_, uri, line, endLine, character) => {
    const { proxy, client, fromServer, start, toClient } = setup();
    proxy.setCells("note:1", CELLS);
    start();
    client({ id: 12, method: "textDocument/rename", params: {
      textDocument: { uri: proxy.cellUri("note:1", "a") }, position: { line: 1, character: 0 }, newName: "frame",
    } });
    const valid = { range: { start: { line: 5, character: 6 }, end: { line: 5, character: 8 } }, newText: "frame" };
    const other = { range: { start: { line, character: 1 }, end: { line: endLine, character } }, newText: "frame" };
    fromServer({ id: 12, result: { documentChanges: [
      { textDocument: { uri: NOTE_URI }, edits: [valid] }, { textDocument: { uri }, edits: [other] },
    ] } });
    expect(toClient.at(-1)?.error?.message).toContain("outside");
    expect(toClient.at(-1)?.result).toBeUndefined();
  });

  it("rejects overlapping rename edits rather than sending them to the editor", () => {
    const { proxy, client, fromServer, start, toClient } = setup();
    proxy.setCells("note:1", CELLS);
    start();
    client({ id: 8, method: "textDocument/rename", params: {
      textDocument: { uri: proxy.cellUri("note:1", "a") }, position: { line: 1, character: 1 }, newName: "frame",
    } });
    const edit = { range: { start: { line: 3, character: 0 }, end: { line: 3, character: 2 } }, newText: "frame" };
    fromServer({ id: 8, result: { changes: { [NOTE_URI]: [edit, edit] } } });
    expect(toClient.at(-1)?.error?.code).toBe(-32602);
  });

  it("splits the edits of a rename by cell", () => {
    const { proxy, client, fromServer, start, toClient } = setup();
    proxy.setCells("note:1", CELLS);
    start();
    client({ id: 9, method: "textDocument/rename", params: {
      textDocument: { uri: proxy.cellUri("note:1", "a") }, position: { line: 1, character: 1 }, newName: "frame",
    } });
    const edit = (line: number, from: number) => ({ range: { start: { line, character: from }, end: { line, character: from + 2 } }, newText: "frame" });
    fromServer({ id: 9, result: { documentChanges: [{ textDocument: { uri: NOTE_URI, version: 1 }, edits: [edit(3, 0), edit(4, 0), edit(5, 6)] }] } });
    expect(toClient.at(-1)!.result).toEqual({ changes: {
      [proxy.cellUri("note:1", "a")]: [edit(1, 0)],
      [proxy.cellUri("note:1", "b")]: [edit(0, 9), edit(1, 6)],
    } });
  });

  it("answers a configuration request of the server from the settings of the language", () => {
    const { fromServer, start, toServer, toClient } = setup({
      settings: (section) => (section === "python" ? { pythonPath: "/venv/bin/python" } : undefined),
    });
    start();
    toClient.length = 0;
    fromServer({ id: "s1", method: "workspace/configuration", params: { items: [{ section: "python" }, { section: "other" }] } });
    expect(toServer.at(-1)).toEqual({ jsonrpc: "2.0", id: "s1", result: [{ pythonPath: "/venv/bin/python" }, null] });
    expect(toClient).toEqual([]);
  });

  it("tells the client to send full cell text, and offers no formatting", () => {
    const { start, toClient } = setup();
    start();
    expect(toClient[0].result.capabilities).toEqual({ textDocumentSync: { openClose: true, change: 1 }, hoverProvider: true });
  });

  it("writes the file before it opens the document, and saves it again after an edit", async () => {
    vi.useFakeTimers();
    try {
      const saved: string[] = [];
      const { proxy, start, toServer } = setup({ saveDocument: async (name, text) => { saved.push(`${name}: ${text.split("\n").at(-1)}`); } });
      proxy.setCells("note:1", [CELLS[0]]);
      start(1);
      expect(toServer.some((m) => m.method === "textDocument/didOpen")).toBe(false);
      await vi.advanceTimersByTimeAsync(0);
      expect(saved).toEqual(["note_1.py: df = spark.range(3)"]);
      expect(toServer.at(-1)!.method).toBe("textDocument/didOpen");

      proxy.setCells("note:1", [{ id: "a", text: "%pyspark\ndf = spark.range(4)" }]);
      expect(toServer.at(-1)!.method).toBe("textDocument/didChange");
      await vi.advanceTimersByTimeAsync(1000);
      expect(saved.at(-1)).toBe("note_1.py: df = spark.range(4)");
      expect(toServer.at(-1)).toMatchObject({ method: "textDocument/didSave", params: { textDocument: { uri: NOTE_URI } } });
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not reuse the text of a closed editor when the note reopens", () => {
    const { proxy, start, client, lastToServer } = setup();
    proxy.setCells("note:1", CELLS);
    start();
    const uri = proxy.cellUri("note:1", "a");
    client({ method: "textDocument/didOpen", params: { textDocument: { uri, text: "previous" } } });
    proxy.closeNote("note:1");
    proxy.setCells("note:1", [{ id: "a", text: "new copy" }]);
    expect(lastToServer("textDocument/didOpen").params.textDocument.text).toBe(PRELUDE + "\nnew copy");
  });

  it("cancels requests on close and ignores late replies after reopening", () => {
    const { proxy, start, client, fromServer, toClient, toServer } = setup();
    proxy.setCells("note:1", CELLS);
    start();
    client({ id: 41, method: "textDocument/hover", params: {
      textDocument: { uri: proxy.cellUri("note:1", "a") }, position: { line: 1, character: 1 },
    } });
    proxy.closeNote("note:1");
    proxy.setCells("note:1", CELLS);
    fromServer({ id: 41, result: { contents: "stale" } });
    expect(toServer.find(m => m.method === "$/cancelRequest")?.params).toEqual({ id: 41 });
    expect(toClient.filter(m => m.id === 41)).toMatchObject([{ error: { code: -32800 } }]);
  });

  it("settles a cancelled completion once even if the server replies late", () => {
    const { proxy, start, client, fromServer, toClient } = setup();
    proxy.setCells("note:1", CELLS);
    start();
    client({ id: 42, method: "textDocument/completion", params: {
      textDocument: { uri: proxy.cellUri("note:1", "a") }, position: { line: 1, character: 1 },
    } });
    client({ method: "$/cancelRequest", params: { id: 42 } });
    fromServer({ id: 42, result: [] });
    expect(toClient.filter(m => m.id === 42)).toMatchObject([{ error: { code: -32800 } }]);
  });

  it("cancels a timed-out request without forwarding late results", () => {
    vi.useFakeTimers();
    try {
      const { proxy, start, client, fromServer, toClient, toServer } = setup();
      proxy.setCells("note:1", CELLS);
      start();
      client({ id: 43, method: "textDocument/hover", params: {
        textDocument: { uri: proxy.cellUri("note:1", "a") }, position: { line: 1, character: 1 },
      } });
      vi.advanceTimersByTime(16000);
      fromServer({ id: 43, result: { contents: "late" } });
      expect(toServer.find(m => m.method === "$/cancelRequest")?.params).toEqual({ id: 43 });
      expect(toClient.filter(m => m.id === 43)).toEqual([]);
    } finally { vi.useRealTimers(); }
  });

  it("closes the document of a note that closes", () => {
    const { proxy, start, lastToServer } = setup();
    proxy.setCells("note:1", CELLS);
    start();
    proxy.closeNote("note:1");
    expect(lastToServer("textDocument/didClose").params).toEqual({ textDocument: { uri: NOTE_URI } });
  });
});

describe("single edit", () => {
  it("covers only the changed part, and does not cut a surrogate pair", () => {
    expect(singleEdit("a\nbc\nd", "a\nbXc\nd")).toEqual({
      range: { start: { line: 1, character: 1 }, end: { line: 1, character: 1 } }, newText: "X",
    });
    const edit = singleEdit("x = '😀'", "x = '😁'");
    expect(edit.range).toEqual({ start: { line: 0, character: 5 }, end: { line: 0, character: 7 } });
    expect(edit.newText).toBe("😁");
  });
});
