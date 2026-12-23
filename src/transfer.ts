import { counted, formatBytes } from "./format";
import { callSidecar } from "./sidecar";
import { listenToSidecar, onSidecarNotification } from "./sidecarEvents";
import { endTask, reportError, reportInfo, reportSuccess, startTask, updateTask, type TaskState } from "./status";

const PROGRESS_METHOD = "transfer.progress";
const CANCEL_METHOD = "transfer.cancel";
const CANCEL_RETRY_MS = 500;
const STOPPED_ERROR = /^-32011:\s*(?:The transfer was stopped\.)?\s*/;

export interface TransferProgress { done: number; total: number | null }

export interface TransferCall {
  method: string;
  params: Record<string, unknown>;
  connectionId: string;
}

export class TransferStopped extends Error {
  constructor(readonly detail = "") {
    super("The transfer was stopped.");
  }
}

export function stoppedFrom(reason: unknown): TransferStopped | null {
  if (reason instanceof TransferStopped) return reason;
  const text = String(reason);
  return STOPPED_ERROR.test(text) ? new TransferStopped(text.replace(STOPPED_ERROR, "")) : null;
}

export function reportStopped(subject: string, { detail }: TransferStopped): void {
  const text = `Stopped the ${subject}`;
  reportInfo(detail ? `${text}. ${detail}` : text);
}

export function transferState(label: string, { done, total }: TransferProgress): TaskState {
  if (!total) return { label: `${label} ${formatBytes(done)}`, progress: undefined };
  return { label: `${label} ${formatBytes(done)} of ${formatBytes(total)}`, progress: done / total };
}

// The size of all files together is not known. Each file is thus an equal part of the progress.
export function stateOfFiles(label: string, index: number, count: number, progress?: TransferProgress): TaskState {
  if (!progress) return { label, progress: count > 1 ? index / count : undefined };
  if (count === 1) return transferState(label, progress);
  const file = transferState(`${label} File ${index + 1}:`, progress);
  return { label: file.label, progress: (index + (file.progress ?? 0)) / count };
}

// The sidecar does not know a transfer before its request arrives. A tunnel or a keychain prompt can delay the request.
async function cancelTransfer(id: string, isRunning: () => boolean): Promise<void> {
  while (isRunning()) {
    const { stopped } = await callSidecar<{ stopped: boolean }>(CANCEL_METHOD, { id });
    if (stopped) return;
    await new Promise((resolve) => setTimeout(resolve, CANCEL_RETRY_MS));
  }
}

export interface FollowedTransfer {
  ready: Promise<unknown>;
  stop: () => void;
  end: () => void;
}

export function followTransfer(id: string, onProgress: (progress: TransferProgress) => void): FollowedTransfer {
  let running = true;
  const stopListening = onSidecarNotification<TransferProgress & { id: string }>(PROGRESS_METHOD, (progress) => {
    if (progress.id === id) onProgress(progress);
  });
  return {
    ready: listenToSidecar().catch((e) => console.warn("the app cannot show the progress of a transfer", e)),
    stop: () => void cancelTransfer(id, () => running).catch(reportError),
    end: () => { running = false; stopListening(); },
  };
}

export interface TransferRunner {
  run: <T>(call: TransferCall, onProgress: (progress: TransferProgress) => void) => Promise<T>;
  stop: () => void;
  checkStop: () => void;
}

/** Runs transfers. A stop ends all running transfers, and the runner then starts no other transfer. */
export function createTransferRunner(): TransferRunner {
  let stopRequested = false;
  const running = new Set<FollowedTransfer>();

  function checkStop() {
    if (stopRequested) throw new TransferStopped();
  }

  async function run<T>(call: TransferCall, onProgress: (progress: TransferProgress) => void): Promise<T> {
    const transferId = crypto.randomUUID();
    const transfer = followTransfer(transferId, onProgress);
    try {
      await transfer.ready;
      checkStop();
      running.add(transfer);
      return await callSidecar<T>(call.method, { ...call.params, transferId }, call.connectionId);
    } catch (e) {
      throw stoppedFrom(e) ?? e;
    } finally {
      transfer.end();
      running.delete(transfer);
    }
  }

  function stop() {
    stopRequested = true;
    running.forEach((transfer) => transfer.stop());
  }

  return { run, stop, checkStop };
}

/** Runs a transfer as a task that the user can stop. */
async function runTransferTask<T>(label: string, call: TransferCall, stateOf: (progress: TransferProgress) => TaskState): Promise<T> {
  const runner = createTransferRunner();
  const task = startTask(label, undefined, runner.stop);
  try {
    return await runner.run<T>(call, (progress) => updateTask(task, stateOf(progress)));
  } finally {
    endTask(task);
  }
}

export function reportTransferError(subject: string, reason: unknown): void {
  const stopped = stoppedFrom(reason);
  if (stopped) reportStopped(subject, stopped);
  else reportError(reason);
}

/** Deletes a folder as a task that the user can stop. The progress is the number of deleted items. The result is true only if all was deleted. */
export async function deleteFolder<T>(name: string, noun: string, call: TransferCall, done: (result: T) => string): Promise<boolean> {
  const label = `Deleting "${name}"…`;
  try {
    const result = await runTransferTask<T>(label, call, (progress) => ({ label: `${label} ${counted(progress.done, noun)}` }));
    reportSuccess(done(result));
    return true;
  } catch (e) {
    reportTransferError(`delete of "${name}"`, e);
    return false;
  }
}

/** Asks for the destination, and downloads the file to it. */
export async function downloadFile(name: string, call: TransferCall): Promise<void> {
  try {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const dest = await save({ defaultPath: name });
    if (!dest) return;
    const label = `Downloading "${name}"…`;
    const { bytes } = await runTransferTask<{ bytes: number }>(label, { ...call, params: { ...call.params, dest } },
      (progress) => transferState(label, progress));
    reportSuccess(`Saved ${formatBytes(bytes)} to ${dest}`);
  } catch (e) {
    reportTransferError(`download of "${name}"`, e);
  }
}
