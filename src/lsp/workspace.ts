import { LSPPlugin, Workspace, type LSPClient, type WorkspaceFile } from "@codemirror/lsp-client";
import { EditorState, Text, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { confirmDialog } from "../dialogs";
import { counted } from "../format";
import { reportInfo } from "../status";

const PREVIEW_LINES = 12;
type Point = { line: number; character: number };
type RenameEdit = { range: { start: Point; end: Point }; newText: string };
type PlacedEdit = { start: Point; end: Point; from: number; to: number; newText: string };
type ChangedLine = { preview: { label: string; before: string; after: string }; edits: number };

type WorkspaceFileUpdate = ReturnType<Workspace["syncFiles"]>[number];

/** Gives the edits in the order of the text, or null when they do not fit the text or overlap. */
function placedEdits(doc: Text, edits: RenameEdit[]): PlacedEdit[] | null {
  const isInside = ({ line, character }: Point) => Number.isInteger(line) && line >= 0 && line < doc.lines &&
    Number.isInteger(character) && character >= 0 && character <= doc.line(line + 1).length;
  if (!edits.every(({ range }) => isInside(range.start) && isInside(range.end))) return null;
  const place = ({ line, character }: Point) => doc.line(line + 1).from + character;
  const placed = edits.map(({ range, newText }) => ({ ...range, from: place(range.start), to: place(range.end), newText }))
    .sort((a, b) => a.from - b.from);
  return placed.every(({ from, to }, i) => from <= to && (i === 0 || placed[i - 1].to <= from)) ? placed : null;
}

/** Edits of the same line are one change in the preview. */
function changedLines(cell: string, doc: Text, edits: PlacedEdit[]): ChangedLine[] {
  const lines: ChangedLine[] = [];
  let lineEnd = -1;
  for (const { start, end, from, newText } of edits) {
    const first = doc.line(start.line + 1);
    const last = doc.line(end.line + 1);
    if (start.line !== lineEnd) {
      lines.push({ preview: { label: `${cell}:${start.line + 1}`, before: first.text, after: first.text }, edits: 0 });
    }
    const line = lines.at(-1)!;
    const { preview } = line;
    if (end.line !== start.line) preview.before += doc.sliceString(first.to, last.to);
    preview.after = preview.after.slice(0, preview.after.length - (first.to - from)) + newText + last.text.slice(end.character);
    line.edits++;
    lineEnd = end.line;
  }
  return lines;
}

const cellName = (uri: string) => uri.slice(uri.lastIndexOf("/") + 1);

class CellFile implements WorkspaceFile {
  constructor(
    readonly uri: string,
    readonly languageId: string,
    public version: number,
    public doc: Text,
    public view: EditorView | null,
  ) {}

  getView(): EditorView | null { return this.view; }
}

/**
 * One file for each cell editor. A jump to a different cell asks `reveal` to make the editor of that cell,
 * because an editor exists only after its paragraph came near the viewport.
 */
export class NotebookWorkspace extends Workspace {
  files: CellFile[] = [];
  private readonly versions = new Map<string, number>();
  private readonly writers = new Map<string, (text: string) => void>();
  private readonly renamed = new Map<string, { before: Text; after: Text }>();

  constructor(client: LSPClient, private readonly reveal: (uri: string) => Promise<void>) {
    super(client);
  }

  /** The editor of a cell has the newest text. */
  private docOf(uri: string): Text | undefined {
    const file = this.getFile(uri);
    return file?.getView()?.state.doc ?? file?.doc;
  }

  private nextVersion(uri: string): number {
    const version = (this.versions.get(uri) ?? -1) + 1;
    this.versions.set(uri, version);
    return version;
  }

  // Rename takes a snapshot of all workspace files, including cells outside the viewport.
  register(uri: string, language: string, text: string, write: (text: string) => void): void {
    this.writers.set(uri, write);
    const existing = this.files.find(file => file.uri === uri);
    if (existing?.view || existing?.doc.toString() === text) return;
    const doc = Text.of(text.split(/\r?\n/));
    if (existing) existing.doc = doc;
    else this.files.push(new CellFile(uri, language, this.nextVersion(uri), doc, null));
  }

  unregister(uri: string): void {
    if (this.renamed.has(uri)) this.renamed.clear();
    this.writers.delete(uri);
    this.versions.delete(uri);
    this.files = this.files.filter(file => file.uri !== uri || file.view);
  }

  connected(): void {
    for (const file of this.files) if (file.view) this.client.didOpen(file);
  }

  async previewDefinition(uri: string, line: number, character: number) {
    const file = this.getFile(uri);
    const doc = this.docOf(uri);
    if (!doc || !Number.isInteger(line) || line < 0 || line >= doc.lines) return reportInfo("No notebook definition found.");
    const target = doc.line(line + 1);
    const from = doc.line(Math.max(1, line)).from;
    const to = doc.line(Math.min(doc.lines, line + 3)).to;
    if (!await confirmDialog({ title: `Definition: ${cellName(uri)}:${line + 1}`,
      message: doc.sliceString(from, to), confirmLabel: "Go to definition" })) return;
    if (this.getFile(uri) !== file) return reportInfo("The cell closed. Try again.");
    const view = await this.displayFile(uri);
    if (!view || !view.state.doc.eq(doc)) return reportInfo("The cell changed. Try again.");
    view.dispatch({ selection: { anchor: Math.min(target.to, target.from + Math.max(0, character)) }, scrollIntoView: true });
    view.focus();
  }

  async reviewRename(response: { changes: Record<string, RenameEdit[]> }) {
    const snapshots = new Map<string, Text>();
    const changed: ChangedLine[] = [];
    let count = 0;
    for (const [uri, edits] of Object.entries(response.changes)) {
      const doc = this.docOf(uri);
      const placed = doc && placedEdits(doc, edits);
      if (!placed) return false;
      snapshots.set(uri, doc);
      count += edits.length;
      changed.push(...changedLines(cellName(uri), doc, placed));
    }
    if (!count) return false;
    const shown = changed.slice(0, PREVIEW_LINES);
    const hidden = shown.reduce((rest, line) => rest - line.edits, count);
    if (!await confirmDialog({
      title: `Rename: ${counted(count, "edit")} in ${counted(snapshots.size, "cell")}`,
      edits: shown.map(({ preview }) => preview),
      message: hidden ? counted(hidden, "more change") : undefined,
      confirmLabel: "Apply rename",
    })) return false;
    if ([...snapshots].some(([uri, doc]) => this.docOf(uri) !== doc)) {
      reportInfo("The notebook changed. Try the rename again.");
      return false;
    }
    this.renamed.clear();
    return true;
  }

  undoRename(uri: string) {
    if (!this.renamed.has(uri)) return false;
    const edits = [...this.renamed];
    if (!edits.every(([key, change]) => this.docOf(key)?.eq(change.after))) {
      reportInfo("A renamed cell changed. Use Undo in that cell instead.");
      return true;
    }
    this.renamed.clear();
    for (const [key, change] of edits) {
      this.updateFile(key, { changes: { from: 0, to: change.after.length, insert: change.before }, userEvent: "undo.rename" });
    }
    return true;
  }

  updateFile(uri: string, update: TransactionSpec): void {
    const file = this.getFile(uri);
    if (!file) return;
    const view = file.getView();
    const before = view?.state.doc ?? file.doc;
    const next = EditorState.create({ doc: before }).update(update).newDoc;
    if (update.userEvent === "rename") this.renamed.set(uri, { before, after: next });
    if (view) return super.updateFile(uri, update);
    file.doc = next;
    this.writers.get(uri)?.(next.toString());
  }

  syncFiles(): readonly WorkspaceFileUpdate[] {
    const updates: WorkspaceFileUpdate[] = [];
    for (const file of this.files) {
      if (!file.view) continue;
      const plugin = LSPPlugin.get(file.view);
      if (!plugin || plugin.unsyncedChanges.empty) continue;
      updates.push({ changes: plugin.unsyncedChanges, file, prevDoc: file.doc });
      file.doc = file.view.state.doc;
      file.version = this.nextVersion(file.uri);
      plugin.clear();
    }
    return updates;
  }

  openFile(uri: string, languageId: string, view: EditorView): void {
    this.files = this.files.filter((f) => f.uri !== uri);
    const file = new CellFile(uri, languageId, this.nextVersion(uri), view.state.doc, view);
    this.files.push(file);
    this.client.didOpen(file);
  }

  closeFile(uri: string, view: EditorView): void {
    const file = this.files.find((f) => f.uri === uri && f.view === view);
    if (!file) return;
    if (this.writers.has(uri)) {
      file.view = null;
      file.doc = view.state.doc;
    } else this.files = this.files.filter((f) => f !== file);
    this.client.didClose(uri);
  }

  async displayFile(uri: string): Promise<EditorView | null> {
    if (!this.getFile(uri)?.getView()) await this.reveal(uri);
    const view = this.getFile(uri)?.getView() ?? null;
    view?.focus();
    return view;
  }
}
