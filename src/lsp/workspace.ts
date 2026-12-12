import { LSPPlugin, Workspace, type LSPClient, type WorkspaceFile } from "@codemirror/lsp-client";
import { EditorState, Text, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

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
