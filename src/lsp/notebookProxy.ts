import type { Transport } from "@codemirror/lsp-client";
import { answerForClient } from "./clientAnswer";
import { NoteDocument, type NotebookLanguage } from "./noteDocument";
import { cellAtLine, isInCell, placeCells, toCellRange, toServerPosition, type PlacedCell } from "./placedCell";
import { mapPositions, type TextEdit } from "./positions";
import { isValidRename } from "./renameCheck";

export interface NotebookCell {
  id: string;
  text: string;
}

interface CellAddress {
  noteKey: string;
  cellId: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the shape depends on the message
type Json = Record<string, any>;

const FULL_SYNC = 1;
const INCREMENTAL_SYNC = 2;
// Metals compiles a note before it answers the first requests.
export const REQUEST_TIMEOUT_MS = 15000;

const FORMAT_METHOD = "textDocument/rangeFormatting";
/** These answers have no meaning after an edit, or outside the cell. */
const CELL_ONLY_METHODS = new Set([FORMAT_METHOD, "textDocument/inlayHint"]);
// The error codes of the language server protocol.
const REQUEST_CANCELLED = -32800;
const CONTENT_MODIFIED = -32801;
const INVALID_PARAMS = -32602;
const NOTE_CHANGED = { code: CONTENT_MODIFIED, message: "The notebook changed. Try the rename again." };
const INVALID_RENAME = {
  code: INVALID_PARAMS, message: "Rename stopped. Edits overlap or fall outside the current cells or document version.",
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
    note.setCells(placeCells(cells.map((cell) => {
      const uri = this.cellUri(noteKey, cell.id);
      this.cellAddresses.set(uri, { noteKey, cellId: cell.id });
      return { id: cell.id, uri, text: this.openTexts.get(uri) ?? cell.text };
    }), this.preludeLines));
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
      this.toClient({ jsonrpc: "2.0", id, error: { code: REQUEST_CANCELLED, message: "Notebook closed." } });
    }
    note.close();
  }

  private createNote(key: string): NoteDocument {
    const note = new NoteDocument(key, this.workspaceUri, this.language, {
      notify: (method, params) => this.notify(method, params),
      isReady: () => this.ready,
      isIncremental: () => this.incremental,
      diagnosticsCleared: ({ cells }) => cells.filter(({ uri }) => this.openTexts.has(uri)).forEach(({ uri }) => this.publishCell(uri)),
    });
    this.notes.set(key, note);
    return note;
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
    this.locate(this.cellAddresses.get(uri) ?? null)?.note.setCellText(uri, text);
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
      case undefined: return this.server.send(raw);
      case "initialize":
        this.initializeId = message.id;
        return this.server.send(raw);
      case "initialized": return this.startNotes(raw);
      case "$/cancelRequest": return this.cancelRequest(raw, message.params.id);
      case "textDocument/didOpen": return this.openCell(uri!, message.params.textDocument.text);
      case "textDocument/didChange": return this.changeCell(uri!, message.params.contentChanges);
      case "textDocument/didClose":
        this.openTexts.delete(uri!);
        return;
      default: return this.forwardFromCell(raw, message, uri);
    }
  }

  private startNotes(raw: string): void {
    this.server.send(raw);
    this.ready = true;
    this.notes.forEach((note) => note.sync());
  }

  private cancelRequest(raw: string, id: string | number): void {
    this.server.send(raw);
    if (this.takeRequest(id)) this.toClient({ jsonrpc: "2.0", id, error: { code: REQUEST_CANCELLED, message: "Request cancelled." } });
  }

  private openCell(uri: string, text: string): void {
    this.setCellText(uri, text);
    // CodeMirror cannot dispatch diagnostics while it constructs the editor plugin.
    queueMicrotask(() => { if (this.openTexts.has(uri)) this.publishCell(uri); });
  }

  private changeCell(uri: string, changes: Json[]): void {
    const full = changes.findLast((change) => change.range === undefined);
    if (full) this.setCellText(uri, full.text);
  }

  private forwardFromCell(raw: string, message: Json, uri: string | undefined): void {
    const { id, method } = message;
    const address = this.addressOf(method, uri);
    const place = this.locate(address);
    if (uri && !place) {
      if (id !== undefined) this.toClient({ jsonrpc: "2.0", id, result: null });
      return;
    }
    if (method === "textDocument/completion") this.lastCompletion = address;
    if (id !== undefined) this.watchRequest(id, method, address, place?.note.version);
    if (!place) return this.server.send(raw);
    const params = mapPositions(message.params, (position) => toServerPosition(position, place.cell)) as Json;
    if (uri) params.textDocument = { ...params.textDocument, uri: place.note.uri };
    this.server.send(JSON.stringify({ ...message, params }));
  }

  // The request for the details of a suggestion names no cell.
  private addressOf(method: string, uri: string | undefined): CellAddress | null {
    if (uri) return this.cellAddresses.get(uri) ?? null;
    return method === "completionItem/resolve" ? this.lastCompletion : null;
  }

  private watchRequest(id: string | number, method: string, address: CellAddress | null, version: number | undefined): void {
    const timer = setTimeout(() => {
      if (this.takeRequest(id)) this.notify("$/cancelRequest", { id });
    }, REQUEST_TIMEOUT_MS);
    this.pending.set(id, { method, address, version, timer });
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
    if (message.id === this.initializeId) return this.receiveCapabilities(message);
    const request = this.takeRequest(message.id);
    if (!request) return;
    if (message.result == null) return this.toClient(message);
    const place = this.locate(request.address);
    const current = place?.note.version === request.version ? place : null;
    const refusal = request.method === "textDocument/rename" ? renameRefusal(current?.note, message.result) : null;
    if (refusal) return this.toClient({ jsonrpc: "2.0", id: message.id, error: refusal });
    const result = CELL_ONLY_METHODS.has(request.method)
      ? answerInCell(request.method, message.result, current?.cell)
      : message.result;
    this.toClient({
      ...message, result: answerForClient(result, place?.cell ?? null, (uri) => this.noteByUri(uri)?.cells),
    });
  }

  private receiveCapabilities(message: Json): void {
    this.initializeId = undefined;
    const capabilities = message.result?.capabilities;
    if (!capabilities) return this.toClient(message);
    this.toClient({ ...message, result: { ...message.result, capabilities: this.clientCapabilities(capabilities) } });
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
