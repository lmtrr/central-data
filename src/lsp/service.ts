import { Channel, invoke } from "@tauri-apps/api/core";
import {
  findReferences, findReferencesKeymap, hoverTooltips, jumpToDefinition, jumpToDefinitionKeymap, LSPClient,
  renameKeymap, renameSymbol, serverCompletion, serverDiagnostics, showSignatureHelp, signatureHelp, type Transport,
} from "@codemirror/lsp-client";
import type { Extension } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import DOMPurify from "dompurify";
import { createSignal } from "solid-js";
import { setting } from "../store";
import { reportError } from "../status";
import { DEFAULT_SPARK_VERSION, notebookLanguage, pythonPackages, type ServerKind } from "./languages";
import { NotebookProxy, type NotebookCell } from "./notebookProxy";
import { NotebookWorkspace } from "./workspace";

const SERVER_EXIT_METHOD = "$/serverExit";
// Metals compiles a note before it answers the first requests.
const REQUEST_TIMEOUT_MS = 15000;
const RESTART_WAIT_MS = 30000;
export const SPARK_VERSION_SETTING = "lsp.sparkVersion";

export interface LspStatus {
  installed: boolean;
  workspace: string;
  pythonPath: string | null;
}

export interface NotebookServer {
  stop(): Promise<void>;
  setCells(noteKey: string, cells: NotebookCell[], write: (id: string, text: string) => void): void;
  closeNote(noteKey: string): void;
  /** The editor extension that connects one cell editor to the server. */
  cellExtension(noteKey: string, cellId: string): Extension;
  cellUri(noteKey: string, cellId: string): string;
}

const revealers = new Map<string, () => Promise<void>>();
const servers = new Map<ServerKind, Promise<NotebookServer | null>>();
const stoppedAt = new Map<ServerKind, number>();
type Phase = "Starting" | "Active" | "Stopped" | "Not installed" | "Failed" | "Stopping";
const [states, setStates] = createSignal<Partial<Record<ServerKind, { phase: Phase; server?: NotebookServer }>>>({});
export const serverState = (kind: ServerKind) => states()[kind];

function publish(kind: ServerKind, phase: Phase, server?: NotebookServer) {
  setStates(previous => ({ ...previous, [kind]: { phase, server } }));
}

export async function stopServer(kind: ServerKind) {
  const running = servers.get(kind);
  stoppedAt.delete(kind);
  publish(kind, "Stopping");
  try {
    await (await running)?.stop();
  } finally {
    servers.delete(kind);
    publish(kind, "Stopped");
  }
}

export const sparkVersion = (): string => setting(SPARK_VERSION_SETTING, DEFAULT_SPARK_VERSION);

export function lspStatus(kind: ServerKind): Promise<LspStatus> {
  return invoke<LspStatus>("lsp_status", { kind, version: sparkVersion() });
}

export async function installServer(kind: ServerKind, onProgress: (line: string) => void): Promise<void> {
  const progress = new Channel<string>();
  progress.onmessage = onProgress;
  const packages = kind === "python" ? pythonPackages(sparkVersion()) : [];
  await invoke("lsp_install", { kind, version: sparkVersion(), packages, onProgress: progress });
  servers.delete(kind);
  stoppedAt.delete(kind);
}

/** Lets a jump to a definition open the editor of a cell that has no editor yet. */
export function registerCellRevealer(uri: string, reveal: () => Promise<void>): () => void {
  revealers.set(uri, reveal);
  return () => { if (revealers.get(uri) === reveal) revealers.delete(uri); };
}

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

async function processTransport(kind: ServerKind, version: string, onExit: () => void): Promise<Transport & { stop(): Promise<void> }> {
  const handlers = new Set<(message: string) => void>();
  const fromServer = new Channel<string>();
  fromServer.onmessage = (message) => {
    if (message.includes(SERVER_EXIT_METHOD) && JSON.parse(message).method === SERVER_EXIT_METHOD) onExit();
    else handlers.forEach((handler) => handler(message));
  };
  const id = await invoke<number>("lsp_start", { kind, version, onMessage: fromServer });
  // Each call is a separate IPC request. The chain keeps the messages in the order of the client.
  let sent: Promise<unknown> = Promise.resolve();
  return {
    stop: () => invoke<void>("lsp_stop", { id }),
    send(message) {
      sent = sent.then(() => invoke("lsp_send", { id, message })).catch((e) => console.warn("[lsp]", e));
    },
    subscribe: (handler) => { handlers.add(handler); },
    unsubscribe: (handler) => { handlers.delete(handler); },
  };
}

async function start(kind: ServerKind): Promise<NotebookServer | null> {
  const version = sparkVersion();
  const status = await lspStatus(kind);
  if (!status?.installed) return null;
  let exited = false;
  let client: LSPClient | undefined;
  const transport = await processTransport(kind, version, () => {
    if (exited) return;
    exited = true;
    servers.delete(kind);
    stoppedAt.set(kind, Date.now());
    client?.disconnect();
    if (client) void transport.stop().catch(reportError);
    publish(kind, "Failed");
    reportError(`The ${kind} language server stopped. Restart it from More > Language servers.`);
  });
  if (exited) {
    await transport.stop();
    return null;
  }
  const proxy = new NotebookProxy(transport, notebookLanguage(kind, {
    sparkVersion: version,
    pythonPath: status.pythonPath,
    saveDocument: (name, text) => invoke("lsp_write_file", { kind, version, name, text }),
  }), status.workspace);
  client = new LSPClient({
    rootUri: status.workspace,
    timeout: REQUEST_TIMEOUT_MS,
    sanitizeHTML: (html) => DOMPurify.sanitize(html),
    workspace: (c) => new NotebookWorkspace(c, (uri) => revealers.get(uri)?.() ?? Promise.resolve()),
    extensions: [
      { clientCapabilities: { workspace: { configuration: true } } },
      serverCompletion(), hoverTooltips(), signatureHelp(), serverDiagnostics(), intellijKeymap, jumpOnCommandClick,
    ],
  }).connect(proxy.transport);
  try {
    await client.initializing;
  } catch (error) {
    if (exited) return null;
    exited = true;
    client.disconnect();
    await transport.stop();
    throw error;
  }
  if (exited) return null;
  const workspace = client.workspace as NotebookWorkspace;
  const notes = new Map<string, Set<string>>();
  return {
    async stop() {
      exited = true;
      client?.disconnect();
      await transport.stop();
    },
    setCells(noteKey, cells, write) {
      const previous = notes.get(noteKey);
      const uris = new Set<string>();
      for (const cell of cells) {
        const uri = proxy.cellUri(noteKey, cell.id);
        uris.add(uri);
        workspace.register(uri, proxy.languageId, cell.text, text => write(cell.id, text));
      }
      previous?.forEach(uri => { if (!uris.has(uri)) workspace.unregister(uri); });
      notes.set(noteKey, uris);
      proxy.setCells(noteKey, cells);
    },
    closeNote(noteKey) {
      notes.get(noteKey)?.forEach(uri => workspace.unregister(uri));
      notes.delete(noteKey);
      proxy.closeNote(noteKey);
    },
    cellUri: (noteKey, cellId) => proxy.cellUri(noteKey, cellId),
    cellExtension: (noteKey, cellId) => client!.plugin(proxy.cellUri(noteKey, cellId), proxy.languageId),
  };
}

/** The running server of a language. Starts it on the first call. Null when the server is not installed. */
export function notebookServer(kind: ServerKind): Promise<NotebookServer | null> {
  const running = servers.get(kind);
  if (running) return running;
  // A server that stops again and again must not start in a loop.
  if (Date.now() - (stoppedAt.get(kind) ?? -RESTART_WAIT_MS) < RESTART_WAIT_MS) return Promise.resolve(null);
  publish(kind, "Starting");
  const starting = start(kind).catch((e) => {
    reportError(`Cannot start the ${kind} language server: ${e}`);
    stoppedAt.set(kind, Date.now());
    return null;
  });
  servers.set(kind, starting);
  void starting.then(server => {
    if (servers.get(kind) !== starting) return;
    if (!server) servers.delete(kind);
    publish(kind, server ? "Active" : stoppedAt.has(kind) ? "Failed" : "Not installed", server ?? undefined);
  });
  return starting;
}
