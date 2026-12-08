import { invoke } from "@tauri-apps/api/core";
import { dismissToast, pushToast, toastError } from "./toast";

// The native side gives macOS a promise for the file. It runs the method when the user drops the file.
export interface DraggableFile {
  name: string;
  method: "zeppelin.note.export" | "hdfs.download";
  params: Record<string, unknown>;
  connectionId: string;
}

export type DragDownloadEvent =
  | { id: number; name: string; state: "started" | "finished" }
  | { id: number; name: string; state: "failed"; error: string };

const DRAG_DOWNLOAD_EVENT = "drag-download";
// A message for a download that ends at once is only noise.
const PROGRESS_DELAY_MS = 400;

interface Progress { timer: ReturnType<typeof setTimeout>; toast?: number }
const running = new Map<number, Progress>();

export function dragOut(file: DraggableFile): void {
  void invoke("drag_file_promise", { ...file }).catch(toastError);
}

function showProgress(id: number, name: string): void {
  const progress: Progress = {
    timer: setTimeout(() => { progress.toast = pushToast("progress", `Downloading "${name}"…`); }, PROGRESS_DELAY_MS),
  };
  running.set(id, progress);
}

function clearProgress(id: number): void {
  const progress = running.get(id);
  if (!progress) return;
  clearTimeout(progress.timer);
  if (progress.toast !== undefined) dismissToast(progress.toast);
  running.delete(id);
}

export function handleDragDownloadEvent(event: DragDownloadEvent): void {
  if (event.state === "started") { showProgress(event.id, event.name); return; }
  clearProgress(event.id);
  if (event.state === "failed") toastError(`Could not download "${event.name}": ${event.error}`);
}

export async function installDragOutFeedback(): Promise<void> {
  const { listen } = await import("@tauri-apps/api/event");
  await listen<DragDownloadEvent>(DRAG_DOWNLOAD_EVENT, (event) => handleDragDownloadEvent(event.payload));
}
