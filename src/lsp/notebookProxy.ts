import type { Transport } from "@codemirror/lsp-client";
import { answerForClient } from "./clientAnswer";
import { cellAtLine, isInCell, placeCells, toCellRange, toServerPosition, withCellText, type PlacedCell } from "./placedCell";
import { mapPositions, singleEdit, type Range, type TextEdit } from "./positions";
import { isValidRename } from "./renameCheck";

interface Diagnostic { range: Range; message: string; [key: string]: unknown }

export interface NotebookCell {
  id: string;
  text: string;
}

export interface NotebookLanguage {
  languageId: string;
  fileExtension: string;
  /** The code before the first cell. It declares the names that the interpreter gives to each paragraph. */
  prelude: string;
  /** The answer to a `workspace/configuration` request of the server for one section. */
  settings(section: string | undefined): unknown;
  hidesDiagnostic?(message: string): boolean;
  /** Writes a note document to the workspace folder, for a server that compiles the file on the disk. */
  saveDocument?(fileName: string, text: string): Promise<unknown>;
}

interface NoteDocument {
  key: string;
  uri: string;
  fileName: string;
  cells: PlacedCell[];
  version: number;
  sentText: string | null;
  diagnostics: Diagnostic[];
  opening: boolean;
  saveTimer?: ReturnType<typeof setTimeout>;
}

interface CellAddress {
  noteKey: string;
  cellId: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the shape depends on the message
type Json = Record<string, any>;

const FULL_SYNC = 1;
const INCREMENTAL_SYNC = 2;
const SAVE_DEBOUNCE_MS = 1000;
// Metals compiles a note before it answers the first requests.
export const REQUEST_TIMEOUT_MS = 15000;

const FORMAT_METHOD = "textDocument/rangeFormatting";
/** These answers have no meaning after an edit, or outside the cell. */
const CELL_ONLY_METHODS = new Set([FORMAT_METHOD, "textDocument/inlayHint"]);
const NOTE_CHANGED = { code: -32801, message: "The notebook changed. Try the rename again." };
const INVALID_RENAME = {
  code: -32602, message: "Rename stopped. Edits overlap or fall outside the current cells or document version.",
};

function renameRefusal(note: NoteDocument | undefined, rename: Json) {
  if (!note) return NOTE_CHANGED;
  return isValidRename(note, rename) ? null : INVALID_RENAME;
}

function answerInCell(method: string, result: unknown, cell: PlacedCell | undefined): unknown[] {
  if (!cell || !Array.isArray(result)) return [];
  if (method !== FORMAT_METHOD) return result.filter((hint: Json) => isInCell(hint.position, cell));
  // Reject the whole format if it touches a different cell. Never clamp an edit to a cell boundary.
  const isInside = result.every(({ range }: TextEdit) => isInCell(range.start, cell) && isInCell(range.end, cell));
  return isInside ? result : [];
}

/**
 * Stands between an LSP client that sees each notebook cell as a file and a language server that sees
 * one document for each note. The document is the prelude and then the code of all cells of one language.
 */
export class NotebookProxy {
  readonly transport: Transport;
  private readonly clientHandlers = new Set<(message: string) => void>();
  private readonly notes = new Map<string, NoteDocument>();
  private readonly cellAddresses = new Map<string, CellAddress>();
  private readonly openTexts = new Map<string, string>();
  private readonly pending = new Map<string | number, {
    method: string; address: CellAddress | null; version?: number; timer: ReturnType<typeof setTimeout>;
  }>();
  private readonly preludeLines: number;
  private initializeId: string | number | undefined;
  private ready = false;
  private incremental = false;
  private lastCompletion: CellAddress | null = null;
  private readonly fromServer = (message: string) => this.receiveFromServer(message);

  constructor(
    private readonly server: Transport,
    private readonly language: NotebookLanguage,
    private readonly workspaceUri: string,
  ) {
    this.preludeLines = language.prelude.split("\n").length;
    this.transport = {
      send: (message) => this.receiveFromClient(message),
      subscribe: (handler) => { this.clientHandlers.add(handler); },
      unsubscribe: (handler) => { this.clientHandlers.delete(handler); },
    };
    server.subscribe(this.fromServer);
  }

  get languageId(): string {
    return this.language.languageId;
  }

  cellUri(noteKey: string, cellId: string): string {
    return `cell:${noteKey}/${cellId}.${this.language.fileExtension}`;
  }

  /** Sets the cells of a note, in the order of the note. The text of an open editor wins over the given text. */
  setCells(noteKey: string, cells: NotebookCell[]): void {
    const note = this.notes.get(noteKey) ?? this.createNote(noteKey);
    for (const cell of note.cells) this.cellAddresses.delete(cell.uri);
    note.cells = placeCells(cells.map((cell) => {
      const uri = this.cellUri(noteKey, cell.id);
      this.cellAddresses.set(uri, { noteKey, cellId: cell.id });
      return { id: cell.id, uri, text: this.openTexts.get(uri) ?? cell.text };
    }), this.preludeLines);
    this.sync(note);
  }

  closeNote(noteKey: string): void {
    const note = this.notes.get(noteKey);
    if (!note) return;
    this.notes.delete(noteKey);
    for (const cell of note.cells) {
      this.cellAddresses.delete(cell.uri);
      this.openTexts.delete(cell.uri);
    }
    if (this.lastCompletion?.noteKey === noteKey) this.lastCompletion = null;
    for (const [id, request] of this.pending) {
      if (request.address?.noteKey !== noteKey) continue;
      this.takeRequest(id);
      this.notify("$/cancelRequest", { id });
      this.toClient({ jsonrpc: "2.0", id, error: { code: -32800, message: "Notebook closed." } });
    }
    clearTimeout(note.saveTimer);
    if (note.sentText !== null) this.notify("textDocument/didClose", { textDocument: { uri: note.uri } });
  }

  private createNote(key: string): NoteDocument {
    const fileName = `${key.replace(/[^A-Za-z0-9_-]/g, "_")}.${this.language.fileExtension}`;
    const note: NoteDocument = {
      key, fileName, uri: `${this.workspaceUri}/${fileName}`, cells: [], version: 0, sentText: null, diagnostics: [], opening: false,
    };
    this.notes.set(key, note);
    return note;
  }

  private documentText(note: NoteDocument): string {
    return [this.language.prelude, ...note.cells.map((cell) => cell.lines.join("\n"))].join("\n");
  }

  private sync(note: NoteDocument): void {
    if (!this.ready || note.opening) return;
    const text = this.documentText(note);
    if (text === note.sentText) return;
    const save = this.language.saveDocument;
    if (note.sentText === null && save) {
      // The build server takes a file as a source only when the file is on the disk.
      note.opening = true;
      void save(note.fileName, text).catch(() => undefined).then(() => {
        note.opening = false;
        if (this.notes.get(note.key) === note) this.send(note, save);
      });
      return;
    }
    this.send(note, save);
  }

  private send(note: NoteDocument, save: NotebookLanguage["saveDocument"]): void {
    const text = this.documentText(note);
    const textDocument = { uri: note.uri, version: ++note.version };
    if (note.sentText === null) {
      this.notify("textDocument/didOpen", { textDocument: { ...textDocument, languageId: this.language.languageId, text } });
    } else {
      if (note.diagnostics.length) {
        note.diagnostics = [];
        queueMicrotask(() => {
          if (this.notes.get(note.key) !== note || note.diagnostics.length) return;
          for (const cell of note.cells) if (this.openTexts.has(cell.uri)) this.publishCell(cell.uri);
        });
      }
      const edit = singleEdit(note.sentText, text);
      const change = this.incremental ? { range: edit.range, text: edit.newText } : { text };
      this.notify("textDocument/didChange", { textDocument, contentChanges: [change] });
      if (save) this.saveLater(note, save);
    }
    note.sentText = text;
  }

  // The server compiles on a save. One save after a pause in the edits keeps the compile count low.
  private saveLater(note: NoteDocument, save: NonNullable<NotebookLanguage["saveDocument"]>): void {
    clearTimeout(note.saveTimer);
    note.saveTimer = setTimeout(() => {
      void save(note.fileName, note.sentText ?? "").then(() => {
        if (this.notes.get(note.key) === note) this.notify("textDocument/didSave", { textDocument: { uri: note.uri } });
      }).catch(() => undefined);
    }, SAVE_DEBOUNCE_MS);
  }

  private notify(method: string, params: Json): void {
    this.server.send(JSON.stringify({ jsonrpc: "2.0", method, params }));
  }

  private toClient(message: Json): void {
    const raw = JSON.stringify(message);
    this.clientHandlers.forEach((handler) => handler(raw));
  }

  private locate(address: CellAddress | null): { note: NoteDocument; cell: PlacedCell } | null {
    const note = address && this.notes.get(address.noteKey);
    const cell = note?.cells.find((c) => c.id === address!.cellId);
    return note && cell ? { note, cell } : null;
  }

  private setCellText(uri: string, text: string): void {
    this.openTexts.set(uri, text);
    const place = this.locate(this.cellAddresses.get(uri) ?? null);
    if (!place) return;
    const { note } = place;
    note.cells = withCellText(note.cells, uri, text);
    this.sync(note);
  }

  private takeRequest(id: string | number) {
    const request = this.pending.get(id);
    if (!request) return;
    clearTimeout(request.timer);
    this.pending.delete(id);
    return request;
  }

  private receiveFromClient(raw: string): void {
    const message = JSON.parse(raw) as Json;
    const uri: string | undefined = message.params?.textDocument?.uri;
    switch (message.method) {
      case undefined:
        this.server.send(raw);
        return;
      case "initialize":
        this.initializeId = message.id;
        this.server.send(raw);
        return;
      case "initialized":
        this.server.send(raw);
        this.ready = true;
        this.notes.forEach((note) => this.sync(note));
        return;
      case "$/cancelRequest":
        this.server.send(raw);
        if (this.takeRequest(message.params.id)) {
          this.toClient({ jsonrpc: "2.0", id: message.params.id, error: { code: -32800, message: "Request cancelled." } });
        }
        return;
      case "textDocument/didOpen":
        this.setCellText(uri!, message.params.textDocument.text);
        // CodeMirror cannot dispatch diagnostics while it constructs the editor plugin.
        queueMicrotask(() => { if (this.openTexts.has(uri!)) this.publishCell(uri!); });
        return;
      case "textDocument/didChange": {
        const full = (message.params.contentChanges as Json[]).findLast((change) => change.range === undefined);
        if (full) this.setCellText(uri!, full.text);
        return;
      }
      case "textDocument/didClose":
        this.openTexts.delete(uri!);
        return;
    }
    const address = uri ? this.cellAddresses.get(uri) ?? null
      : message.method === "completionItem/resolve" ? this.lastCompletion : null;
    const place = this.locate(address);
    if (uri && !place) {
      if (message.id !== undefined) this.toClient({ jsonrpc: "2.0", id: message.id, result: null });
      return;
    }
    if (message.method === "textDocument/completion") this.lastCompletion = address;
    if (message.id !== undefined) {
      const id = message.id;
      const timer = setTimeout(() => {
        if (this.takeRequest(id)) this.notify("$/cancelRequest", { id });
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { method: message.method, address, version: place?.note.version, timer });
    }
    if (!place) {
      this.server.send(raw);
      return;
    }
    const params = mapPositions(message.params, (position) => toServerPosition(position, place.cell)) as Json;
    if (uri) params.textDocument = { ...params.textDocument, uri: place.note.uri };
    this.server.send(JSON.stringify({ ...message, params }));
  }

  private receiveFromServer(raw: string): void {
    const message = JSON.parse(raw) as Json;
    if (message.method === undefined) this.receiveAnswer(message);
    else if (message.id !== undefined) this.answerServerRequest(message);
    else if (message.method === "textDocument/publishDiagnostics") this.receiveDiagnostics(message.params);
    else this.toClient(message);
  }

  private receiveDiagnostics({ uri, version, diagnostics }: Json): void {
    const note = this.noteByUri(uri);
    if (!note) return;
    if (version != null && version !== note.version) return;
    note.diagnostics = diagnostics;
    note.cells.forEach((cell) => this.publishCell(cell.uri));
  }

  private receiveAnswer(message: Json): void {
    if (message.id === this.initializeId) {
      this.initializeId = undefined;
      const capabilities = message.result?.capabilities;
      this.toClient(capabilities
        ? { ...message, result: { ...message.result, capabilities: this.clientCapabilities(capabilities) } }
        : message);
      return;
    }
    const request = this.takeRequest(message.id);
    if (!request) return;
    if (message.result == null) {
      this.toClient(message);
      return;
    }
    const place = this.locate(request.address);
    const current = place?.note.version === request.version ? place : null;
    if (request.method === "textDocument/rename") {
      const refusal = renameRefusal(current?.note, message.result);
      if (refusal) {
        this.toClient({ jsonrpc: "2.0", id: message.id, error: refusal });
        return;
      }
    }
    const result = CELL_ONLY_METHODS.has(request.method)
      ? answerInCell(request.method, message.result, current?.cell)
      : message.result;
    this.toClient({
      ...message, result: answerForClient(result, place?.cell ?? null, (uri) => this.noteByUri(uri)?.cells),
    });
  }

  // The client sends the full text of a cell. The proxy makes the edits of the note document from it.
  private clientCapabilities(capabilities: Json): Json {
    const sync = capabilities.textDocumentSync;
    this.incremental = (typeof sync === "number" ? sync : sync?.change) === INCREMENTAL_SYNC;
    const { documentFormattingProvider: _f, ...rest } = capabilities;
    return { ...rest, textDocumentSync: { openClose: true, change: FULL_SYNC } };
  }

  private noteByUri(uri: string): NoteDocument | undefined {
    return [...this.notes.values()].find((note) => note.uri === uri);
  }

  private answerServerRequest(message: Json): void {
    const result = message.method === "workspace/configuration"
      ? (message.params.items as Json[]).map((item) => this.language.settings(item.section) ?? null)
      : null;
    this.server.send(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
  }

  private publishCell(uri: string): void {
    const place = this.locate(this.cellAddresses.get(uri) ?? null);
    if (!place) return;
    const { note, cell } = place;
    const diagnostics = note.diagnostics
      .filter((d) => cellAtLine(note.cells, d.range.start.line) === cell && !this.language.hidesDiagnostic?.(d.message))
      .map((d) => ({ ...d, range: toCellRange(d.range, cell) }));
    this.toClient({ jsonrpc: "2.0", method: "textDocument/publishDiagnostics", params: { uri, diagnostics } });
  }
}
