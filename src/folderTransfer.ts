import { errorText } from "./errorText";
import { counted } from "./format";
import { reportError, reportSuccess, updateTask } from "./status";
import {
  reportTransferError, stateOfFiles, stoppedFrom, TransferStopped, type TransferCall, type TransferProgress,
  type TransferRunner,
} from "./transfer";

const PARALLEL_FILES = 4;
const MAX_FAILURES_IN_A_ROW = 5;

export interface Outcome {
  complete: number;
  bytes: number;
  failed: number;
  firstFailure: string;
  stopped: boolean;
  /** Tells which part of a stopped item is complete. */
  stopDetail?: string;
}

interface FolderTransfer<File> {
  files: File[];
  label: string;
  runner: TransferRunner;
  task: number;
  callOf: (file: File) => TransferCall;
  parallel?: number;
  /** The word after the number of complete files in the progress. */
  doneWord?: string;
  onComplete?: (file: File) => void;
}

/** Sends some files at the same time. A file that fails does not stop the others. */
export async function transferFiles<File extends { relativePath: string[] }>(
  { files, label, runner, task, callOf, parallel = PARALLEL_FILES, doneWord = "complete", onComplete }: FolderTransfer<File>,
): Promise<Outcome> {
  const outcome: Outcome = { complete: 0, bytes: 0, failed: 0, firstFailure: "", stopped: false };
  // A stopped file keeps its part, so that the bar does not go back.
  const parts = new Map<File, number>();
  let failuresInARow = 0;
  let startsFiles = true;
  let next = 0;

  function show(progress?: TransferProgress) {
    if (files.length === 1) { updateTask(task, stateOfFiles(label, 0, 1, progress)); return; }
    const sum = [...parts.values()].reduce((total, part) => total + part, outcome.complete + outcome.failed);
    updateTask(task, { label: `${label} ${outcome.complete} ${doneWord}`, progress: sum / files.length });
  }

  function follow(file: File, progress: TransferProgress) {
    const part = progress.total ? progress.done / progress.total : 0;
    parts.set(file, Math.min(1, Math.max(part, parts.get(file) ?? 0)));
    show(progress);
  }

  const reasonOf = (file: File, reason: string) => `${file.relativePath.join("/")}: ${reason}`;

  function countFailure(file: File, reason: unknown) {
    parts.delete(file);
    outcome.failed++;
    outcome.firstFailure ||= reasonOf(file, errorText(reason));
    if (++failuresInARow === MAX_FAILURES_IN_A_ROW) startsFiles = false;
  }

  async function send(file: File) {
    try {
      const result = await runner.run<{ bytes?: number } | null>(callOf(file), (progress) => follow(file, progress));
      parts.delete(file);
      outcome.complete++;
      outcome.bytes += result?.bytes ?? 0;
      failuresInARow = 0;
      onComplete?.(file);
    } catch (e) {
      const stopped = stoppedFrom(e);
      if (stopped) {
        outcome.stopped = true;
        if (stopped.detail) outcome.stopDetail ??= reasonOf(file, stopped.detail);
        startsFiles = false;
        return;
      }
      countFailure(file, e);
    }
    show();
  }

  async function sendNextFiles() {
    while (startsFiles && next < files.length) await send(files[next++]);
  }

  show();
  await Promise.all(Array.from({ length: parallel }, sendNextFiles));
  return outcome;
}

export function leftOutNote(verb: "save" | "upload", count: number): string {
  if (count === 0) return "";
  return ` The app did not ${verb} ${count === 1 ? "1 link or special item" : `${count} links or special items`}.`;
}

interface Report {
  action: "download" | "upload" | "delete";
  /** The name of the folder in quotes, or the number of items. */
  subject: string;
  /** The number of files, or of items for a delete. */
  count: number;
  /** Tells which files or items are complete. */
  done: string;
  /** The sentence about the items that are not files. */
  note: string;
}

function failureText({ action, subject, count }: Report, note: string, { complete, failed, firstFailure, stopped }: Outcome): string {
  const isDelete = action === "delete";
  const noun = isDelete ? "item" : "file";
  const source = isDelete ? "" : ` from ${subject}`;
  const notTried = count - complete - failed;
  const end = notTried > 0 && !stopped
    ? ` The app stopped after ${MAX_FAILURES_IN_A_ROW} failures in a row and did not try ${counted(notTried, noun)}.`
    : "";
  return `Could not ${action} ${failed.toLocaleString()} of ${counted(count, noun)}${source}.${end}${note} The first failure is ${firstFailure}`;
}

export function reportOutcome(report: Report, outcome: Outcome): void {
  const { action, subject, note } = report;
  const detail = outcome.stopDetail ? ` ${outcome.stopDetail}` : "";
  const done = note || detail ? `${report.done}.${note}${detail}` : report.done;
  const showsDone = outcome.stopped || outcome.complete > 0 || outcome.failed === 0;
  if (outcome.stopped) reportTransferError(`${action} of ${subject}`, new TransferStopped(done));
  else if (showsDone) reportSuccess(done);
  if (outcome.failed > 0) reportError(failureText(report, showsDone ? "" : note, outcome));
}
