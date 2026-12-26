import { withCellText, type PlacedCell } from "./placedCell";
import { singleEdit, type Range } from "./positions";

export interface Diagnostic { range: Range; message: string; [key: string]: unknown }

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

interface ServerLink {
  notify(method: string, params: Record<string, unknown>): void;
  /** The server accepts documents. */
  isReady(): boolean;
  /** The server takes the changed part of a document instead of its full text. */
  isIncremental(): boolean;
  /** An edit made the diagnostics old, and the server did not send new ones yet. */
  diagnosticsCleared(note: NoteDocument): void;
}

const SAVE_DEBOUNCE_MS = 1000;

/** The document of one note on the language server: the prelude and then the code of all cells of one language. */
export class NoteDocument {
  readonly uri: string;
  cells: PlacedCell[] = [];
  version = 0;
  diagnostics: Diagnostic[] = [];
  private readonly fileName: string;
  private sentText: string | null = null;
  private isOpening = false;
  private isClosed = false;
  private saveTimer?: ReturnType<typeof setTimeout>;

  constructor(
    key: string,
    workspaceUri: string,
    private readonly language: NotebookLanguage,
    private readonly server: ServerLink,
  ) {
    this.fileName = `${key.replace(/[^A-Za-z0-9_-]/g, "_")}.${language.fileExtension}`;
    this.uri = `${workspaceUri}/${this.fileName}`;
  }

  setCells(cells: PlacedCell[]): void {
    this.cells = cells;
    this.sync();
  }

  setCellText(uri: string, text: string): void {
    this.setCells(withCellText(this.cells, uri, text));
  }

  close(): void {
    this.isClosed = true;
    clearTimeout(this.saveTimer);
    if (this.sentText !== null) this.server.notify("textDocument/didClose", { textDocument: { uri: this.uri } });
  }

  sync(): void {
    if (!this.server.isReady() || this.isOpening) return;
    const text = this.text();
    if (text === this.sentText) return;
    if (this.sentText !== null) return this.change(this.sentText, text);
    if (!this.language.saveDocument) return this.open(text);
    // The build server takes a file as a source only when the file is on the disk.
    this.isOpening = true;
    void this.language.saveDocument(this.fileName, text).catch(() => undefined).then(() => {
      this.isOpening = false;
      if (!this.isClosed) this.open(this.text());
    });
  }

  private text(): string {
    return [this.language.prelude, ...this.cells.map((cell) => cell.lines.join("\n"))].join("\n");
  }

  private open(text: string): void {
    const { languageId } = this.language;
    this.sentText = text;
    this.server.notify("textDocument/didOpen", { textDocument: { uri: this.uri, version: ++this.version, languageId, text } });
  }

  private change(before: string, text: string): void {
    this.sentText = text;
    if (this.diagnostics.length) this.clearDiagnostics();
    const edit = singleEdit(before, text);
    const change = this.server.isIncremental() ? { range: edit.range, text: edit.newText } : { text };
    this.server.notify("textDocument/didChange", {
      textDocument: { uri: this.uri, version: ++this.version }, contentChanges: [change],
    });
    if (this.language.saveDocument) this.saveLater(this.language.saveDocument);
  }

  private clearDiagnostics(): void {
    this.diagnostics = [];
    queueMicrotask(() => {
      if (!this.isClosed && !this.diagnostics.length) this.server.diagnosticsCleared(this);
    });
  }

  // The server compiles on a save. One save after a pause in the edits keeps the compile count low.
  private saveLater(save: NonNullable<NotebookLanguage["saveDocument"]>): void {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      void save(this.fileName, this.sentText ?? "").then(() => {
        if (!this.isClosed) this.server.notify("textDocument/didSave", { textDocument: { uri: this.uri } });
      }).catch(() => undefined);
    }, SAVE_DEBOUNCE_MS);
  }
}
