import { invoke } from "@tauri-apps/api/core";
import type { FileSystemType } from "./connections/types";
import { endTask, reportError, startTask } from "./status";

// The native side gives macOS a promise for the file. It runs the method when the user drops the file.
export interface DraggableFile {
  name: string;
  method: "zeppelin.note.export" | `${FileSystemType}.download` | "s3.download";
  params: Record<string, unknown>;
  connectionId: string;
}

export type DragDownloadEvent =
  | { id: number; name: string; state: "started" | "finished" }
  | { id: number; name: string; state: "failed"; error: string };

const DRAG_DOWNLOAD_EVENT = "drag-download";
// A message for a download that ends at once is only noise.
const PROGRESS_DELAY_MS = 400;

interface Progress { timer: ReturnType<typeof setTimeout>; task?: number }
const running = new Map<number, Progress>();

export function dragOut(file: DraggableFile): void {
  void invoke("drag_file_promise", { ...file }).catch(reportError);
}

function showProgress(id: number, name: string): void {
  const progress: Progress = {
    timer: setTimeout(() => { progress.task = startTask(`Downloading "${name}"…`); }, PROGRESS_DELAY_MS),
  };
  running.set(id, progress);
}

function clearProgress(id: number): void {
  const progress = running.get(id);
  if (!progress) return;
  clearTimeout(progress.timer);
  if (progress.task !== undefined) endTask(progress.task);
  running.delete(id);
}

export function handleDragDownloadEvent(event: DragDownloadEvent): void {
  if (event.state === "started") { showProgress(event.id, event.name); return; }
  clearProgress(event.id);
  if (event.state === "failed") reportError(`Could not download "${event.name}": ${event.error}`);
}

export async function installDragOutFeedback() {
  const { listen } = await import("@tauri-apps/api/event");
  return listen<DragDownloadEvent>(DRAG_DOWNLOAD_EVENT, (event) => handleDragDownloadEvent(event.payload));
}
