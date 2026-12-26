import { open } from "@tauri-apps/plugin-dialog";
import { errorText } from "./errorText";
import { callSidecar } from "./sidecar";
import { connExtras } from "./connections/params";
import type { Connection, ObjectStoreType, WritableFileSystemType } from "./connections/types";
import { confirmDialog } from "./dialogs";
import { connectionById } from "./store";
import { uploadFolder, type LocalFolder } from "./folderUpload";
import { uiZoom } from "./appearance";
import { counted } from "./format";
import { createNameLookup } from "./remoteNames";
import { endTask, reportError, reportInfo, reportSuccess, startTask, updateTask } from "./status";
import {
  createTransferRunner, reportStopped, stateOfFiles, stoppedFrom, TransferStopped, type TransferCall, type TransferProgress,
} from "./transfer";
import { isObjectStore, objectUri } from "./views/objectStores";
import { invalidatePreviews, queryClient } from "./views/spark/query";

export interface DropTarget {
  kind: "zeppelin" | WritableFileSystemType | ObjectStoreType;
  connId: string;
  path: string;
  hidesDotFiles?: boolean;
}

export const NOTES_CHANGED_EVENT = "zeppelin-notes-changed";
const DROP_KINDS: readonly string[] = ["zeppelin", "hdfs", "sftp", "s3", "azure"] satisfies DropTarget["kind"][];
const TARGET_SELECTOR = "[data-drop-kind]";
const TARGET_CLASS = "drop-target";
const ROOT = "/";
const FILE_EXISTS = /already exists/i;
const HIDDEN_NOTE = " The list hides the names that start with a dot.";
const NO_TARGET_HINT = "Drop the files on a Zeppelin folder, an HDFS folder, an SFTP folder, an S3 folder or an Azure folder.";

export function isDropKind(kind: string | undefined): kind is DropTarget["kind"] {
  return kind !== undefined && DROP_KINDS.includes(kind);
}

export function dropTargetOf(el: Element | null): DropTarget | null {
  const zone = el?.closest<HTMLElement>(TARGET_SELECTOR);
  if (!zone) return null;
  const { dropKind, dropConn, dropPath } = zone.dataset;
  if (!isDropKind(dropKind) || !dropConn) return null;
  return { kind: dropKind, connId: dropConn, path: dropPath ?? "" };
}

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

const hiddenNote = (target: DropTarget, names: string[]) =>
  (target.hidesDotFiles && names.some((name) => name.startsWith(".")) ? HIDDEN_NOTE : "");

// The result is the remote path or key of the file. It is null when the user decides not to send the file.
type Send = (source: string, run: RunUpload) => Promise<string | null>;
type RunUpload = (call: TransferCall) => Promise<unknown>;

interface Transfer {
  noun: string;
  inProgress: string;
  done: string;
  place: string;
  stoppable: boolean;
  send: Send;
  refresh: (sentPaths: string[]) => void;
}

type Upload = (overwrite: boolean) => Promise<unknown>;

async function uploadFile(name: string, folder: string, send: Upload): Promise<boolean> {
  try {
    await send(false);
    return true;
  } catch (e) {
    if (e instanceof TransferStopped || !FILE_EXISTS.test(String(e))) throw e;
  }
  const replace = await confirmDialog({
    title: `Replace "${name}"?`,
    message: `A file with this name is already in ${folder}. The upload replaces it.`,
    confirmLabel: "Replace",
    danger: true,
  });
  if (!replace) return false;
  await send(true);
  return true;
}

async function uploadToFileSystem(
  service: WritableFileSystemType, conn: Connection, source: string, folder: string, name: string, run: RunUpload,
): Promise<string | null> {
  const path = `${folder === ROOT ? "" : folder}/${name}`;
  const isSent = await uploadFile(name, folder, (overwrite) => run({
    method: `${service}.upload`,
    params: { baseUrl: conn.url, ...connExtras(conn), path, source, overwrite },
    connectionId: conn.id,
  }));
  return isSent ? path : null;
}

async function uploadToObjectStore(
  service: ObjectStoreType, conn: Connection, source: string, prefix: string, name: string, run: RunUpload,
): Promise<string | null> {
  const key = `${prefix}${name}`;
  const isSent = await uploadFile(name, objectUri(conn, prefix), (overwrite) => run({
    method: `${service}.upload`,
    params: { ...connExtras(conn), key, source, overwrite },
    connectionId: conn.id,
  }));
  return isSent ? key : null;
}

function transferFor(conn: Connection, target: DropTarget): Transfer {
  if (target.kind === "zeppelin") {
    return {
      noun: "note",
      inProgress: "Importing",
      done: "Imported",
      place: `into /${target.path}`,
      stoppable: false,
      send: async (source) => {
        await callSidecar("zeppelin.note.import", { url: conn.url, ...connExtras(conn), source, folder: target.path }, conn.id);
        return target.path;
      },
      refresh: () => window.dispatchEvent(new CustomEvent(NOTES_CHANGED_EVENT, { detail: conn.id })),
    };
  }
  const { kind, path } = target;
  const nameFor = createNameLookup(kind, conn, path);
  return {
    noun: "file",
    inProgress: "Uploading",
    done: "Uploaded",
    place: `to ${isObjectStore(kind) ? objectUri(conn, path) : path}`,
    stoppable: true,
    send: async (source, run) => {
      const name = await nameFor(baseName(source), "file");
      return isObjectStore(kind)
        ? uploadToObjectStore(kind, conn, source, path, name, run)
        : uploadToFileSystem(kind, conn, source, path, name, run);
    },
    refresh: (sentPaths) => {
      void queryClient.invalidateQueries({ queryKey: [conn.id, `${kind}.list`] });
      invalidatePreviews(conn.id, kind, sentPaths);
    },
  };
}

interface Outcome {
  sent: { name: string; path: string }[];
  failures: string[];
  /** The file at which the user or the server stopped the transfer. */
  stopped: { name: string; reason: TransferStopped } | null;
}

async function sendFiles(files: string[], transfer: Transfer): Promise<Outcome> {
  const label = `${transfer.inProgress} ${counted(files.length, transfer.noun)} ${transfer.place}…`;
  const runner = createTransferRunner();
  const task = startTask(label, undefined, transfer.stoppable ? runner.stop : undefined);
  const outcome: Outcome = { sent: [], failures: [], stopped: null };
  for (const [index, source] of files.entries()) {
    const name = baseName(source);
    const show = (progress?: TransferProgress) => updateTask(task, stateOfFiles(label, index, files.length, progress));
    show();
    try {
      const path = await transfer.send(source, (call) => runner.run(call, show));
      if (path !== null) outcome.sent.push({ name, path });
    } catch (e) {
      const reason = stoppedFrom(e);
      if (reason) { outcome.stopped = { name, reason }; break; }
      outcome.failures.push(`${name}: ${errorText(e)}`);
    }
  }
  endTask(task);
  return outcome;
}

/** The result is false after a stop. */
async function uploadFiles(files: string[], target: DropTarget): Promise<boolean> {
  const conn = connectionById(target.connId);
  if (!conn || files.length === 0) return true;
  const transfer = transferFor(conn, target);
  const { sent, failures, stopped } = await sendFiles(files, transfer);
  if (sent.length > 0 || stopped) transfer.refresh(sent.map(({ path }) => path));
  if (sent.length > 0) {
    const done = `${transfer.done} ${counted(sent.length, transfer.noun)} ${transfer.place}`;
    const note = hiddenNote(target, sent.map(({ name }) => name));
    reportSuccess(note ? `${done}.${note}` : done);
  }
  if (stopped) reportStopped(`upload of "${stopped.name}"`, stopped.reason);
  failures.forEach(reportError);
  return !stopped;
}

interface Sources { files: string[]; folders: { name: string; local: LocalFolder }[] }

async function sortSources(sources: string[]): Promise<Sources> {
  const sorted: Sources = { files: [], folders: [] };
  for (const source of sources) {
    try {
      const local = await callSidecar<LocalFolder | { folder: false }>("transfer.localFiles", { source });
      if (local.folder) sorted.folders.push({ name: baseName(source), local });
      else sorted.files.push(source);
    } catch (e) {
      reportError(e);
    }
  }
  return sorted;
}

/** Sends the plain files first, and then the folders. */
export async function uploadDroppedFiles(sources: string[], target: DropTarget): Promise<void> {
  const conn = connectionById(target.connId);
  if (!conn) return;
  const { kind, path } = target;
  if (kind === "zeppelin") { await uploadFiles(sources, target); return; }
  const { files, folders } = await sortSources(sources);
  if (!await uploadFiles(files, target)) return;
  const nameFor = createNameLookup(kind, conn, path);
  for (const { name: localName, local } of folders) {
    const name = await nameFor(localName, "folder");
    if (!await uploadFolder(kind, conn, path, name, local, hiddenNote(target, [name]))) return;
  }
}

export async function pickAndUpload(target: DropTarget): Promise<void> {
  const picked = await open({ multiple: true });
  if (picked) await uploadFiles(picked, target);
}

export async function pickAndUploadFolder(target: DropTarget): Promise<void> {
  const folder = await open({ directory: true });
  if (folder) await uploadDroppedFiles([folder], target);
}

interface Point { x: number; y: number }

type FileDragEvent =
  | { type: "enter"; paths: string[]; position: Point }
  | { type: "over"; position: Point }
  | { type: "drop"; paths: string[]; position: Point }
  | { type: "leave" };

let marked: Element | null = null;
// A drag that started in the app has no file paths. It is not an upload.
let dragHasFiles = false;

function mark(zone: Element | null): void {
  marked?.classList.remove(TARGET_CLASS);
  marked = zone;
  zone?.classList.add(TARGET_CLASS);
}

// Tauri types the position as physical pixels. On macOS the values are AppKit points.
// Do not divide them by the device pixel ratio. A point is one CSS pixel at an interface size of 100 %.
function zoneAt(position: Point): HTMLElement | null {
  const zoom = uiZoom();
  return document.elementFromPoint(position.x / zoom, position.y / zoom)?.closest<HTMLElement>(TARGET_SELECTOR) ?? null;
}

// Files that are dropped on a note go into the folder of the note. Mark that folder.
function receiverOf(zone: HTMLElement | null): Element | null {
  if (!zone?.dataset.dropFile) return zone;
  const rows = zone.closest(".tree")?.querySelectorAll<HTMLElement>(`${TARGET_SELECTOR}:not([data-drop-file])`) ?? [];
  const folder = [...rows].find((row) =>
    row.dataset.dropConn === zone.dataset.dropConn && row.dataset.dropPath === zone.dataset.dropPath);
  return folder ?? zone;
}

function finishDrop(paths: string[], position: Point): void {
  const zone = zoneAt(position);
  const target = dropTargetOf(zone);
  mark(null);
  dragHasFiles = false;
  if (paths.length === 0) return;
  if (!target) { reportInfo(NO_TARGET_HINT); return; }
  void uploadDroppedFiles(paths, { ...target, hidesDotFiles: zone?.dataset.dropHidesDotFiles === "true" });
}

function handleFileDragEvent(payload: FileDragEvent): void {
  if (payload.type === "leave") { dragHasFiles = false; mark(null); return; }
  if (payload.type === "drop") { finishDrop(payload.paths, payload.position); return; }
  if (payload.type === "enter") dragHasFiles = payload.paths.length > 0;
  mark(dragHasFiles ? receiverOf(zoneAt(payload.position)) : null);
}

export async function installFileDrop() {
  const { getCurrentWebview } = await import("@tauri-apps/api/webview");
  return getCurrentWebview().onDragDropEvent((event) => handleFileDragEvent(event.payload));
}
