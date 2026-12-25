import { errorText } from "./errorText";
import { callSidecar } from "./sidecar";
import { connExtras } from "./connections/params";
import type { Connection, ObjectStoreType, WritableFileSystemType } from "./connections/types";
import { confirmDialog } from "./dialogs";
import { connectionById } from "./store";
import { uploadFolder, type LocalFolder } from "./folderUpload";
import { uiZoom } from "./appearance";
import { remoteName } from "./fileNames";
import { counted } from "./format";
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

// The result is false when the user decides not to send the file.
type Send = (source: string, run: RunUpload) => Promise<boolean>;
type RunUpload = (call: TransferCall) => Promise<unknown>;

interface Transfer {
  noun: string;
  inProgress: string;
  done: string;
  place: string;
  stoppable: boolean;
  send: Send;
  refresh: () => void;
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

function uploadToFileSystem(
  service: WritableFileSystemType, conn: Connection, source: string, folder: string, run: RunUpload,
): Promise<boolean> {
  const name = remoteName(baseName(source));
  const parent = folder === ROOT ? "" : folder;
  return uploadFile(name, folder, (overwrite) => run({
    method: `${service}.upload`,
    params: { baseUrl: conn.url, ...connExtras(conn), path: `${parent}/${name}`, source, overwrite },
    connectionId: conn.id,
  }));
}

function uploadToObjectStore(
  service: ObjectStoreType, conn: Connection, source: string, prefix: string, run: RunUpload,
): Promise<boolean> {
  const name = remoteName(baseName(source));
  return uploadFile(name, objectUri(conn, prefix), (overwrite) => run({
    method: `${service}.upload`,
    params: { ...connExtras(conn), key: `${prefix}${name}`, source, overwrite },
    connectionId: conn.id,
  }));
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
        return true;
      },
      refresh: () => window.dispatchEvent(new CustomEvent(NOTES_CHANGED_EVENT, { detail: conn.id })),
    };
  }
  const { kind, path } = target;
  return {
    noun: "file",
    inProgress: "Uploading",
    done: "Uploaded",
    place: `to ${isObjectStore(kind) ? objectUri(conn, path) : path}`,
    stoppable: true,
    send: (source, run) =>
      (isObjectStore(kind) ? uploadToObjectStore(kind, conn, source, path, run) : uploadToFileSystem(kind, conn, source, path, run)),
    refresh: () => {
      void queryClient.invalidateQueries({ queryKey: [conn.id, `${kind}.list`] });
      invalidatePreviews(conn.id, kind);
    },
  };
}

/** The result is false after a stop. */
async function uploadFiles(files: string[], target: DropTarget): Promise<boolean> {
  const conn = connectionById(target.connId);
  if (!conn || files.length === 0) return true;
  const transfer = transferFor(conn, target);
  const label = `${transfer.inProgress} ${counted(files.length, transfer.noun)} ${transfer.place}…`;
  const runner = createTransferRunner();
  const task = startTask(label, undefined, transfer.stoppable ? runner.stop : undefined);
  const sent: string[] = [];
  let stopped: TransferStopped | null = null;
  let stoppedFile = "";
  const failures: string[] = [];
  for (const [index, source] of files.entries()) {
    const show = (progress?: TransferProgress) => updateTask(task, stateOfFiles(label, index, files.length, progress));
    show();
    try {
      if (await transfer.send(source, (call) => runner.run(call, show))) sent.push(baseName(source));
    } catch (e) {
      stopped = stoppedFrom(e);
      stoppedFile = baseName(source);
      if (stopped) break;
      failures.push(`${baseName(source)}: ${errorText(e)}`);
    }
  }
  endTask(task);
  if (sent.length > 0 || stopped) transfer.refresh();
  if (sent.length > 0) {
    const done = `${transfer.done} ${counted(sent.length, transfer.noun)} ${transfer.place}`;
    const note = hiddenNote(target, sent);
    reportSuccess(note ? `${done}.${note}` : done);
  }
  if (stopped) reportStopped(`upload of "${stoppedFile}"`, stopped);
  failures.forEach(reportError);
  return !stopped;
}

/** Sends the plain files first, and then the folders. */
export async function uploadDroppedFiles(sources: string[], target: DropTarget): Promise<void> {
  const conn = connectionById(target.connId);
  if (!conn) return;
  const { kind, path } = target;
  if (kind === "zeppelin") { await uploadFiles(sources, target); return; }
  const files: string[] = [];
  const folders: { name: string; local: LocalFolder }[] = [];
  for (const source of sources) {
    try {
      const local = await callSidecar<LocalFolder | { folder: false }>("transfer.localFiles", { source });
      if (local.folder) folders.push({ name: remoteName(baseName(source)), local });
      else files.push(source);
    } catch (e) {
      reportError(e);
    }
  }
  if (!await uploadFiles(files, target)) return;
  for (const { name, local } of folders) {
    if (!await uploadFolder(kind, conn, path, name, local, hiddenNote(target, [name]))) return;
  }
}

export async function pickAndUpload(target: DropTarget): Promise<void> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const picked = await open({ multiple: true });
  const files = Array.isArray(picked) ? picked : picked ? [picked] : [];
  await uploadFiles(files, target);
}

export async function pickAndUploadFolder(target: DropTarget): Promise<void> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const folder = await open({ directory: true });
  if (folder) await uploadDroppedFiles([folder], target);
}

interface Point { x: number; y: number }

export type FileDragEvent =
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

export function handleFileDragEvent(payload: FileDragEvent): void {
  if (payload.type === "leave") { dragHasFiles = false; mark(null); return; }
  if (payload.type === "drop") { finishDrop(payload.paths, payload.position); return; }
  if (payload.type === "enter") dragHasFiles = payload.paths.length > 0;
  mark(dragHasFiles ? receiverOf(zoneAt(payload.position)) : null);
}

export async function installFileDrop() {
  const { getCurrentWebview } = await import("@tauri-apps/api/webview");
  return getCurrentWebview().onDragDropEvent((event) => handleFileDragEvent(event.payload));
}
