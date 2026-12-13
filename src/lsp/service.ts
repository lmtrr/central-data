import { Channel, invoke } from "@tauri-apps/api/core";
import type { LSPClient, Transport } from "@codemirror/lsp-client";
import type { Extension } from "@codemirror/state";
import { createSignal } from "solid-js";
import { setting } from "../store";
import { reportError } from "../status";
import { DEFAULT_SPARK_VERSION, notebookLanguage, pythonPackages, type ServerKind } from "./languages";
import type { NotebookCell } from "./notebookProxy";
import type { NotebookWorkspace } from "./workspace";

const SERVER_EXIT_METHOD = "$/serverExit";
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
const retries = new Map<ServerKind, ReturnType<typeof setTimeout>>();
const retried = new Set<ServerKind>();
const users = new Map<ServerKind, number>();

function cancelRetry(kind: ServerKind) {
  clearTimeout(retries.get(kind));
  retries.delete(kind);
  retried.delete(kind);
}

export function watchServer(kind: ServerKind) {
  users.set(kind, (users.get(kind) ?? 0) + 1);
  return () => {
    const remaining = (users.get(kind) ?? 1) - 1;
    users.set(kind, remaining);
    if (!remaining) cancelRetry(kind);
  };
}
type Phase = "Starting" | "Active" | "Stopped" | "Not installed" | "Failed" | "Stopping";
const [states, setStates] = createSignal<Partial<Record<ServerKind, { phase: Phase; server?: NotebookServer }>>>({});
export const serverState = (kind: ServerKind) => states()[kind];

function publish(kind: ServerKind, phase: Phase, server?: NotebookServer) {
  setStates(previous => ({ ...previous, [kind]: { phase, server } }));
}

export async function stopServer(kind: ServerKind) {
  cancelRetry(kind);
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
  const { connect, NotebookProxy } = await import("./client");
  let exited = false;
  let active = false;
  let client: LSPClient | undefined;
  const transport = await processTransport(kind, version, () => {
    if (exited) return;
    exited = true;
    servers.delete(kind);
    stoppedAt.set(kind, Date.now());
    client?.disconnect();
    if (client) void transport.stop().catch(reportError);
    publish(kind, "Failed");
    if (active && users.get(kind) && !retried.has(kind)) {
      retried.add(kind);
      retries.set(kind, setTimeout(() => {
        retries.delete(kind);
        if (users.get(kind) && serverState(kind)?.phase === "Failed") void notebookServer(kind);
      }, RESTART_WAIT_MS));
      reportError(`The ${kind} language server stopped. The app will retry once in 30 seconds.`);
      return;
    }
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
  client = connect(status.workspace, proxy.transport, uri => revealers.get(uri)?.() ?? Promise.resolve());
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
  active = true;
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
