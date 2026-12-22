import { callSidecar } from "./sidecar";
import { connExtras } from "./connections/params";
import type { Connection, FileSystemType } from "./connections/types";
import { confirmDialog } from "./dialogs";
import { connectionById } from "./store";
import { uiZoom } from "./appearance";
import { endTask, reportError, reportInfo, reportSuccess, startTask, updateTask } from "./status";
import { queryClient } from "./views/spark/query";

export interface DropTarget {
  kind: "zeppelin" | FileSystemType | "s3";
  connId: string;
  path: string;
}

export const NOTES_CHANGED_EVENT = "zeppelin-notes-changed";
const DROP_KINDS: readonly string[] = ["zeppelin", "hdfs", "sftp", "s3"] satisfies DropTarget["kind"][];
const TARGET_SELECTOR = "[data-drop-kind]";
const TARGET_CLASS = "drop-target";
const ROOT = "/";
const FILE_EXISTS = /already exists/i;
const NO_TARGET_HINT = "Drop the files on a Zeppelin folder, an HDFS folder, an SFTP folder or an S3 folder.";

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
const counted = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

// The result is false when the user decides not to send the file.
type Send = (source: string) => Promise<boolean>;

interface Transfer {
  noun: string;
  inProgress: string;
  done: string;
  place: string;
  send: Send;
  refresh: () => void;
}

type Upload = (overwrite: boolean) => Promise<unknown>;

async function uploadFile(name: string, folder: string, send: Upload): Promise<boolean> {
  try {
    await send(false);
    return true;
  } catch (e) {
    if (!FILE_EXISTS.test(String(e))) throw e;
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

function uploadToFileSystem(service: FileSystemType, conn: Connection, source: string, folder: string): Promise<boolean> {
  const name = baseName(source);
  const parent = folder === ROOT ? "" : folder;
  return uploadFile(name, folder, (overwrite) => callSidecar(
    `${service}.upload`, { baseUrl: conn.url, ...connExtras(conn), path: `${parent}/${name}`, source, overwrite }, conn.id));
}

const s3Place = (conn: Connection, prefix: string) => `s3://${conn.s3?.bucket ?? ""}/${prefix}`;

function uploadToS3(conn: Connection, source: string, prefix: string): Promise<boolean> {
  const name = baseName(source);
  return uploadFile(name, s3Place(conn, prefix), (overwrite) => callSidecar(
    "s3.upload", { ...connExtras(conn), key: `${prefix}${name}`, source, overwrite }, conn.id));
}

function transferFor(conn: Connection, target: DropTarget): Transfer {
  if (target.kind === "zeppelin") {
    return {
      noun: "note",
      inProgress: "Importing",
      done: "Imported",
      place: `into /${target.path}`,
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
    place: `to ${kind === "s3" ? s3Place(conn, path) : path}`,
    send: (source) => (kind === "s3" ? uploadToS3(conn, source, path) : uploadToFileSystem(kind, conn, source, path)),
    refresh: () => void queryClient.invalidateQueries({ queryKey: [conn.id, `${kind}.list`] }),
  };
}

export async function uploadDroppedFiles(files: string[], target: DropTarget): Promise<void> {
  const conn = connectionById(target.connId);
  if (!conn || files.length === 0) return;
  const transfer = transferFor(conn, target);
  const task = startTask(`${transfer.inProgress} ${counted(files.length, transfer.noun)} ${transfer.place}…`);
  let sent = 0;
  const failures: string[] = [];
  for (const [index, source] of files.entries()) {
    // The size of a file is not known. Only a transfer of many files has a progress value.
    if (files.length > 1) updateTask(task, { progress: index / files.length });
    try {
      if (await transfer.send(source)) sent++;
    } catch (e) {
      failures.push(`${baseName(source)}: ${String(e)}`);
    }
  }
  endTask(task);
  if (sent > 0) {
    transfer.refresh();
    reportSuccess(`${transfer.done} ${counted(sent, transfer.noun)} ${transfer.place}`);
  }
  failures.forEach(reportError);
}

export async function pickAndUpload(target: DropTarget): Promise<void> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const picked = await open({ multiple: true });
  const files = Array.isArray(picked) ? picked : picked ? [picked] : [];
  await uploadDroppedFiles(files, target);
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
  const target = dropTargetOf(zoneAt(position));
  mark(null);
  dragHasFiles = false;
  if (paths.length === 0) return;
  if (!target) { reportInfo(NO_TARGET_HINT); return; }
  void uploadDroppedFiles(paths, target);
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
