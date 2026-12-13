import { LSPPlugin, Workspace, type LSPClient, type WorkspaceFile } from "@codemirror/lsp-client";
import { EditorState, Text, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { confirmDialog } from "../dialogs";
import { reportInfo } from "../status";

const PREVIEW_LINES = 12;
type RenameEdit = { range: { start: { line: number; character: number } }; newText: string };

type WorkspaceFileUpdate = ReturnType<Workspace["syncFiles"]>[number];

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

  constructor(client: LSPClient, private readonly reveal: (uri: string) => Promise<void>) {
    super(client);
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
    this.writers.delete(uri);
    this.versions.delete(uri);
    this.files = this.files.filter(file => file.uri !== uri || file.view);
  }

  connected(): void {
    for (const file of this.files) if (file.view) this.client.didOpen(file);
  }

  async previewDefinition(uri: string, line: number, character: number) {
    const file = this.getFile(uri);
    const doc = file?.getView()?.state.doc ?? file?.doc;
    if (!doc || !Number.isInteger(line) || line < 0 || line >= doc.lines) return reportInfo("No notebook definition found.");
    const target = doc.line(line + 1);
    const from = doc.line(Math.max(1, line)).from;
    const to = doc.line(Math.min(doc.lines, line + 3)).to;
    if (!await confirmDialog({ title: `Definition: ${uri.split("/").pop()}:${line + 1}`,
      message: doc.sliceString(from, to), confirmLabel: "Go to definition" })) return;
    if (this.getFile(uri) !== file) return reportInfo("The cell closed. Try again.");
    const view = await this.displayFile(uri);
    if (!view || !view.state.doc.eq(doc)) return reportInfo("The cell changed. Try again.");
    view.dispatch({ selection: { anchor: Math.min(target.to, target.from + Math.max(0, character)) }, scrollIntoView: true });
    view.focus();
  }

  async reviewRename(response: { changes: Record<string, RenameEdit[]> }) {
    const snapshots = new Map<string, Text>();
    const lines: string[] = [];
    let count = 0;
    for (const [uri, edits] of Object.entries(response.changes)) {
      const file = this.getFile(uri);
      if (!file) return false;
      const doc = file.getView()?.state.doc ?? file.doc;
      snapshots.set(uri, doc);
      count += edits.length;
      for (const edit of edits.slice(0, PREVIEW_LINES - lines.length)) {
        const { line, character } = edit.range.start;
        if (line >= doc.lines) return false;
        const text = doc.line(line + 1).text;
        const excerpt = text.slice(Math.max(0, character - 40), character + 60).trim();
        lines.push(`${uri.split("/").pop()}:${line + 1}  ${excerpt} -> ${edit.newText}`);
      }
    }
    if (!count) return false;
    if (count > lines.length) lines.push(`${count - lines.length} more changes`);
    if (!await confirmDialog({ title: `Rename: ${count} edits in ${snapshots.size} cells`, message: lines.join("\n"), confirmLabel: "Apply rename" })) return false;
    for (const [uri, doc] of snapshots) {
      const file = this.getFile(uri);
      if ((file?.getView()?.state.doc ?? file?.doc) !== doc) {
        reportInfo("The notebook changed. Try the rename again.");
        return false;
      }
    }
    return true;
  }

  updateFile(uri: string, update: TransactionSpec): void {
    const file = this.getFile(uri);
    if (!file || file.getView()) return super.updateFile(uri, update);
    const next = EditorState.create({ doc: file.doc }).update(update).newDoc;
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
