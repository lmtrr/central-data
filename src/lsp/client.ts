import {
  findReferences, findReferencesKeymap, hoverTooltips, jumpToDefinition, jumpToDefinitionKeymap, LSPClient,
  renameKeymap, renameSymbol, serverCompletion, serverDiagnostics, showSignatureHelp, signatureHelp, type Transport,
} from "@codemirror/lsp-client";
import { EditorView, keymap } from "@codemirror/view";
import DOMPurify from "dompurify";
import { NotebookWorkspace } from "./workspace";
import { cellTools } from "./cellTools";

export { NotebookProxy } from "./notebookProxy";

// Metals compiles a note before it answers the first requests.
const REQUEST_TIMEOUT_MS = 15000;

// The keys of IntelliJ IDEA, in addition to the keys of the LSP client (F12, F2, Shift-F12).
const intellijKeymap = keymap.of([
  { key: "Mod-b", run: jumpToDefinition },
  { key: "Shift-F6", run: renameSymbol },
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
