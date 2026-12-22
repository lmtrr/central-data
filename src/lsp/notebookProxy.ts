import type { Transport } from "@codemirror/lsp-client";

export interface Position { line: number; character: number }
export interface Range { start: Position; end: Position }
interface Diagnostic { range: Range; message: string; [key: string]: unknown }
interface TextEdit { range: Range; newText: string }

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

interface PlacedCell {
  id: string;
  uri: string;
  lines: string[];
  /** The line of the cell that held the interpreter directive, or -1. */
  directiveLine: number;
  /** The number of characters that the directive took from that line. */
  shift: number;
  start: number;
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

const DIRECTIVE = /^\s*%[\w.-]+(\([^)]*\))?[ \t]*/;
const FULL_SYNC = 1;
const INCREMENTAL_SYNC = 2;
const DROPPED = Symbol("dropped");
const SAVE_DEBOUNCE_MS = 1000;
// Metals compiles a note before it answers the first requests.
export const REQUEST_TIMEOUT_MS = 15000;

function isPosition(value: unknown): value is Position {
  const v = value as Position;
  return typeof v === "object" && v !== null && typeof v.line === "number" && typeof v.character === "number";
}

/** The code of a cell without the interpreter directive. The number of lines stays the same. */
function cellCode(text: string): Pick<PlacedCell, "lines" | "directiveLine" | "shift"> {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const first = lines.findIndex((line) => line.trim() !== "");
  const match = first === -1 ? null : DIRECTIVE.exec(lines[first]);
  if (!match) return { lines, directiveLine: -1, shift: 0 };
  lines[first] = lines[first].slice(match[0].length);
  return { lines, directiveLine: first, shift: match[0].length };
}

function positionAt(text: string, offset: number): Position {
  let line = 0;
  let lineStart = 0;
  for (let i = text.indexOf("\n"); i !== -1 && i < offset; i = text.indexOf("\n", i + 1)) {
    line++;
    lineStart = i + 1;
  }
  return { line, character: offset - lineStart };
}

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/** One edit that changes `before` into `after`. */
export function singleEdit(before: string, after: string): TextEdit {
  const max = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < max && before[prefix] === after[prefix]) prefix++;
  if (prefix > 0 && isHighSurrogate(before.charCodeAt(prefix - 1))) prefix--;
  let suffix = 0;
  while (suffix < max - prefix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++;
  if (suffix > 0 && isLowSurrogate(before.charCodeAt(before.length - suffix))) suffix--;
  return {
    range: { start: positionAt(before, prefix), end: positionAt(before, before.length - suffix) },
    newText: after.slice(prefix, after.length - suffix),
  };
}

function toServerPosition(position: Position, cell: PlacedCell): Position {
  const shift = position.line === cell.directiveLine ? cell.shift : 0;
  return { line: position.line + cell.start, character: Math.max(0, position.character - shift) };
}

// A position outside the cell goes to the nearest end of the cell.
function toCellPosition(position: Position, cell: PlacedCell): Position {
  const shiftOf = (line: number) => (line === cell.directiveLine ? cell.shift : 0);
  const line = position.line - cell.start;
  const last = cell.lines.length - 1;
  if (line < 0) return { line: 0, character: 0 };
  if (line > last) return { line: last, character: cell.lines[last].length + shiftOf(last) };
  return { line, character: position.character + shiftOf(line) };
}

function mapPositions(value: unknown, map: (position: Position) => Position): unknown {
  if (Array.isArray(value)) return value.map((item) => mapPositions(item, map));
  if (typeof value !== "object" || value === null) return value;
  if (isPosition(value)) return map(value);
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapPositions(item, map)]));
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
    let start = this.preludeLines;
    note.cells = cells.map((cell) => {
      const uri = this.cellUri(noteKey, cell.id);
      this.cellAddresses.set(uri, { noteKey, cellId: cell.id });
      const placed = { id: cell.id, uri, start, ...cellCode(this.openTexts.get(uri) ?? cell.text) };
      start += placed.lines.length;
      return placed;
    });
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

  private cellAtLine(note: NoteDocument, line: number): PlacedCell | undefined {
    return note.cells.find((cell) => line >= cell.start && line < cell.start + cell.lines.length);
  }

  private setCellText(uri: string, text: string): void {
    this.openTexts.set(uri, text);
    const place = this.locate(this.cellAddresses.get(uri) ?? null);
    if (!place) return;
    const { note } = place;
    let start = this.preludeLines;
    note.cells = note.cells.map((cell) => {
      const placed = cell.uri === uri ? { ...cell, ...cellCode(text), start } : { ...cell, start };
      start += placed.lines.length;
      return placed;
    });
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
    if (message.method !== undefined && message.id !== undefined) {
      this.answerServerRequest(message);
      return;
    }
    if (message.method === "textDocument/publishDiagnostics") {
      const note = [...this.notes.values()].find((n) => n.uri === message.params.uri);
      if (!note) return;
      if (message.params.version != null && message.params.version !== note.version) return;
      note.diagnostics = message.params.diagnostics;
      note.cells.forEach((cell) => this.publishCell(cell.uri));
      return;
    }
    if (message.method !== undefined) {
      this.toClient(message);
      return;
    }
    if (message.id === this.initializeId) {
      this.initializeId = undefined;
      if (!message.result?.capabilities) this.toClient(message);
      else this.toClient({ ...message, result: { ...message.result, capabilities: this.clientCapabilities(message.result.capabilities) } });
      return;
    }
    const request = this.takeRequest(message.id);
    if (!request) return;
    const place = this.locate(request.address);
    if (message.result == null) {
      this.toClient(message);
      return;
    }
    if (request.method === "textDocument/rename") {
      if (!place || place.note.version !== request.version) {
        this.toClient({ jsonrpc: "2.0", id: message.id, error: { code: -32801, message: "The notebook changed. Try the rename again." } });
        return;
      }
      if (!this.validRename(place.note, message.result)) {
        this.toClient({ jsonrpc: "2.0", id: message.id, error: { code: -32602, message: "Rename stopped. Edits overlap or fall outside the current cells or document version." } });
        return;
      }
    }
    if (request.method === "textDocument/rangeFormatting" || request.method === "textDocument/inlayHint") {
      if (!place || place.note.version !== request.version || !Array.isArray(message.result)) {
        this.toClient({ ...message, result: [] });
        return;
      }
      const { cell } = place;
      const inside = (pos: Position) => {
        const line = cell.lines[pos.line - cell.start];
        return line !== undefined && pos.character >= 0 && pos.character <= line.length;
      };
      // Reject the whole format if it touches a different cell. Never clamp an edit to a cell boundary.
      if (request.method === "textDocument/rangeFormatting") {
        if (message.result.some((e: TextEdit) => !inside(e.range.start) || !inside(e.range.end))) message.result = [];
      } else {
        message.result = message.result.filter((h: Json) => inside(h.position));
      }
    }
    this.toClient({ ...message, result: this.resultToClient(message.result, place?.cell ?? null) });
  }

  // The client sends the full text of a cell. The proxy makes the edits of the note document from it.
  private clientCapabilities(capabilities: Json): Json {
    const sync = capabilities.textDocumentSync;
    this.incremental = (typeof sync === "number" ? sync : sync?.change) === INCREMENTAL_SYNC;
    const { documentFormattingProvider: _f, ...rest } = capabilities;
    return { ...rest, textDocumentSync: { openClose: true, change: FULL_SYNC } };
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
      .filter((d) => this.cellAtLine(note, d.range.start.line) === cell && !this.language.hidesDiagnostic?.(d.message))
      .map((d) => ({ ...d, range: this.rangeInCell(d.range, cell) }));
    this.toClient({ jsonrpc: "2.0", method: "textDocument/publishDiagnostics", params: { uri, diagnostics } });
  }

  private rangeInCell(range: Range, cell: PlacedCell): Range {
    return { start: toCellPosition(range.start, cell), end: toCellPosition(range.end, cell) };
  }

  /** A location in a note document, as a location in the cell that holds it. `DROPPED` when it is in the prelude. */
  private locationToClient(uri: string, range: Range): { uri: string; range: Range } | typeof DROPPED | null {
    const note = [...this.notes.values()].find((n) => n.uri === uri);
    if (!note) return null;
    const cell = this.cellAtLine(note, range.start.line);
    return cell ? { uri: cell.uri, range: this.rangeInCell(range, cell) } : DROPPED;
  }

  private validRename(note: NoteDocument, result: Json) {
    const valid = (edit: TextEdit) => {
      const { start, end } = edit?.range ?? {};
      if (!isPosition(start) || !isPosition(end) || typeof edit.newText !== "string") return false;
      if (start.line > end.line || (start.line === end.line && start.character > end.character)) return false;
      const cell = this.cellAtLine(note, start.line);
      if (!cell) return false;
      return [start, end].every(pos => {
        const line = cell.lines[pos.line - cell.start];
        return line !== undefined && Number.isInteger(pos.character) && pos.character >= 0 && pos.character <= line.length;
      });
    };
    const documents = result.documentChanges ?? [];
    const validDocuments = Array.isArray(documents) && documents.every(change =>
      change?.textDocument?.uri === note.uri && (change.textDocument.version == null || change.textDocument.version === note.version) &&
      Array.isArray(change.edits) && change.edits.every(valid)) &&
      Object.entries(result.changes ?? {}).every(([uri, edits]) => uri === note.uri && Array.isArray(edits) && edits.every(valid));
    if (!validDocuments) return false;
    const edits: TextEdit[] = [...(result.changes?.[note.uri] ?? []), ...documents.flatMap(change => change.edits)];
    const compare = (a: Position, b: Position) => a.line - b.line || a.character - b.character;
    edits.sort((a, b) => compare(a.range.start, b.range.start));
    return edits.every((edit, i) => i === 0 || compare(edits[i - 1].range.end, edit.range.start) <= 0);
  }

  private editsToClient(editsByUri: [string, TextEdit[]][]): Record<string, TextEdit[]> {
    const changes: Record<string, TextEdit[]> = {};
    for (const [uri, edits] of editsByUri) {
      for (const edit of edits) {
        const location = this.locationToClient(uri, edit.range);
        if (location === DROPPED) continue;
        const target = location ?? { uri, range: edit.range };
        (changes[target.uri] ??= []).push({ ...edit, range: target.range });
      }
    }
    return changes;
  }

  private resultToClient(value: unknown, requester: PlacedCell | null): unknown {
    const convert = (item: unknown): unknown => {
      if (Array.isArray(item)) return item.map(convert).filter((converted) => converted !== DROPPED);
      if (typeof item !== "object" || item === null) return item;
      const node = item as Json;
      if (isPosition(node)) return requester ? toCellPosition(node, requester) : node;
      // CodeMirror applies extra completion edits to the current cell only. Do not clamp
      // an import in the prelude or another cell to the start of the interpreter directive.
      if (requester && Array.isArray(node.additionalTextEdits)) {
        const { additionalTextEdits, ...rest } = node;
        const local = (additionalTextEdits as TextEdit[]).filter(({ range }) =>
          range.start.line >= requester.start && range.end.line < requester.start + requester.lines.length);
        return { ...convert(rest) as Json, additionalTextEdits: convert(local) };
      }
      if (typeof node.uri === "string" && node.range) {
        const location = this.locationToClient(node.uri, node.range);
        return location === null ? node : location === DROPPED ? DROPPED : { ...node, ...location };
      }
      if (typeof node.targetUri === "string") {
        const target = this.locationToClient(node.targetUri, node.targetRange);
        if (target === DROPPED) return DROPPED;
        if (target === null) return { ...node, originSelectionRange: convert(node.originSelectionRange) };
        const selection = this.locationToClient(node.targetUri, node.targetSelectionRange);
        return {
          ...node,
          originSelectionRange: convert(node.originSelectionRange),
          targetUri: target.uri,
          targetRange: target.range,
          targetSelectionRange: selection && selection !== DROPPED ? selection.range : target.range,
        };
      }
      if (node.changes || node.documentChanges) {
        const fromChanges = Object.entries((node.changes ?? {}) as Record<string, TextEdit[]>);
        const fromDocuments = ((node.documentChanges ?? []) as Json[])
          .filter((change) => change.textDocument && change.edits)
          .map((change): [string, TextEdit[]] => [change.textDocument.uri, change.edits]);
        return { changes: this.editsToClient([...fromChanges, ...fromDocuments]) };
      }
      return Object.fromEntries(Object.entries(node).map(([key, child]) => [key, convert(child)]));
    };
    const converted = convert(value);
    return converted === DROPPED ? null : converted;
  }
}
