import {
  findReferences, findReferencesKeymap, hoverTooltips, jumpToDefinition, jumpToDefinitionKeymap, LSPClient, LSPPlugin,
  renameKeymap, renameSymbol, serverCompletion, serverDiagnostics, showSignatureHelp, signatureHelp, type Transport,
} from "@codemirror/lsp-client";
import { EditorView, keymap } from "@codemirror/view";
import DOMPurify from "dompurify";
import { NotebookWorkspace } from "./workspace";
import { cellTools } from "./cellTools";
import { REQUEST_TIMEOUT_MS } from "./notebookProxy";
import { reportInfo } from "../status";

export { NotebookProxy } from "./notebookProxy";

type Definition = { uri?: string; targetUri?: string; range?: Start; targetSelectionRange?: Start };
type Start = { start: { line: number; character: number } };

async function preview(plugin: LSPPlugin, position: number) {
  plugin.client.sync();
  const result = await plugin.client.request<unknown, Definition | Definition[] | null>("textDocument/definition", {
    textDocument: { uri: plugin.uri }, position: plugin.toPosition(position),
  });
  const item = Array.isArray(result) ? result[0] : result;
  const uri = item?.uri ?? item?.targetUri;
  const start = (item?.range ?? item?.targetSelectionRange)?.start;
  if (!uri || !start) return reportInfo("No notebook definition found.");
  await (plugin.client.workspace as NotebookWorkspace).previewDefinition(uri, start.line, start.character);
}

// The keys of IntelliJ IDEA, in addition to the keys of the LSP client (F12, F2, Shift-F12).
const intellijKeymap = keymap.of([
  { key: "Mod-b", run: jumpToDefinition },
  { key: "Alt-F12", run(view) {
    const plugin = LSPPlugin.get(view);
    if (!plugin) return false;
    void preview(plugin, view.state.selection.main.head).catch(error => plugin.reportError("Could not find the definition", error));
    return true;
  } },
  { key: "Shift-F6", run: renameSymbol },
  { key: "Mod-Alt-z", run(view) {
    const plugin = LSPPlugin.get(view);
    return !!plugin && (plugin.client.workspace as NotebookWorkspace).undoRename(plugin.uri);
  } },
  { key: "Alt-F7", run: findReferences },
  { key: "Mod-p", run: showSignatureHelp },
  ...jumpToDefinitionKeymap, ...renameKeymap, ...findReferencesKeymap,
]);

const jumpOnCommandClick = EditorView.domEventHandlers({
  mousedown(event, view) {
    if (!event.metaKey || event.button !== 0) return false;
    const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
    if (pos === null) return false;
    view.dispatch({ selection: { anchor: pos } });
    return jumpToDefinition(view);
  },
});

export function connect(workspace: string, transport: Transport, reveal: (uri: string) => Promise<void>) {
  return new NotebookClient({
    rootUri: workspace,
    timeout: REQUEST_TIMEOUT_MS,
    sanitizeHTML: (html) => DOMPurify.sanitize(html),
    workspace: (c) => new NotebookWorkspace(c, reveal),
    extensions: [
      { clientCapabilities: { workspace: { configuration: true }, textDocument: { inlayHint: { dynamicRegistration: false } } } },
      cellTools,
      serverCompletion(), hoverTooltips(), signatureHelp(), serverDiagnostics(), intellijKeymap, jumpOnCommandClick,
    ],
  }).connect(transport);
}

class NotebookClient extends LSPClient {
  override async request<P, R>(method: string, params: P): Promise<R> {
    const response = await super.request<P, R>(method, params);
    if (method !== "textDocument/rename" || !response) return response;
    const workspace = this.workspace as NotebookWorkspace;
    const rename: unknown = response;
    return await workspace.reviewRename(rename as Parameters<NotebookWorkspace["reviewRename"]>[0]) ? response : null as R;
  }
}
