import { invoke } from "@tauri-apps/api/core";
import type { ObjectStoreType, WritableFileSystemType } from "./connections/types";
import { withoutProtocolCode } from "./errorText";
import { endTask, reportError, startTask, updateTask, type TaskState } from "./status";
import { followTransfer, reportStopped, stoppedFrom, transferState, type FollowedTransfer } from "./transfer";

// The native side gives macOS a promise for the file. It runs the method when the user drops the file.
export interface DraggableFile {
  name: string;
  method: "zeppelin.note.export" | `${WritableFileSystemType}.download` | `${ObjectStoreType}.download`;
  params: Record<string, unknown>;
  connectionId: string;
}

export type DragDownloadEvent =
  // Only a download that has progress and a stop has a transfer id.
  | { id: number; name: string; state: "started"; transferId?: string }
  | { id: number; name: string; state: "finished" }
  | { id: number; name: string; state: "failed"; error: string };

const DRAG_DOWNLOAD_EVENT = "drag-download";
// A message for a download that ends at once is only noise.
const PROGRESS_DELAY_MS = 400;

interface RunningDownload {
  timer?: ReturnType<typeof setTimeout>;
  task?: number;
  state: TaskState;
  transfer?: FollowedTransfer;
}
const running = new Map<number, RunningDownload>();

export function dragOut(file: DraggableFile): void {
  void invoke("drag_file_promise", { ...file }).catch(reportError);
}

function showProgress(id: number, name: string, transferId?: string): void {
  const label = `Downloading "${name}"…`;
  const download: RunningDownload = { state: { label } };
  if (transferId) {
    download.transfer = followTransfer(transferId, (progress) => {
      download.state = transferState(label, progress);
      if (download.task !== undefined) updateTask(download.task, download.state);
    });
  }
  download.timer = setTimeout(() => {
    download.task = startTask(download.state.label, download.state.progress, download.transfer?.stop);
  }, PROGRESS_DELAY_MS);
  running.set(id, download);
}

function clearProgress(id: number): void {
  const download = running.get(id);
  if (!download) return;
  clearTimeout(download.timer);
  download.transfer?.end();
  if (download.task !== undefined) endTask(download.task);
  running.delete(id);
}

function reportFailure(name: string, error: string): void {
  const stopped = stoppedFrom(error);
  if (stopped) reportStopped(`download of "${name}"`, stopped);
  else reportError(`Could not download "${name}": ${withoutProtocolCode(error)}`);
}

export function handleDragDownloadEvent(event: DragDownloadEvent): void {
  if (event.state === "started") { showProgress(event.id, event.name, event.transferId); return; }
  clearProgress(event.id);
  if (event.state === "failed") reportFailure(event.name, event.error);
}

export async function installDragOutFeedback() {
  const { listen } = await import("@tauri-apps/api/event");
  return listen<DragDownloadEvent>(DRAG_DOWNLOAD_EVENT, (event) => handleDragDownloadEvent(event.payload));
}
