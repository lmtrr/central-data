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
}

interface FolderTransfer<File> {
  files: File[];
  label: string;
  runner: TransferRunner;
  task: number;
  callOf: (file: File) => TransferCall;
}

/** Sends some files at the same time. A file that fails does not stop the others. */
export async function transferFiles<File extends { relativePath: string[] }>(
  { files, label, runner, task, callOf }: FolderTransfer<File>,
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
    updateTask(task, { label: `${label} ${outcome.complete} complete`, progress: sum / files.length });
  }

  function follow(file: File, progress: TransferProgress) {
    const part = progress.total ? progress.done / progress.total : 0;
    parts.set(file, Math.min(1, Math.max(part, parts.get(file) ?? 0)));
    show(progress);
  }

  function countFailure(file: File, reason: unknown) {
    parts.delete(file);
    outcome.failed++;
    outcome.firstFailure ||= `${file.relativePath.join("/")}: ${String(reason)}`;
    if (++failuresInARow === MAX_FAILURES_IN_A_ROW) startsFiles = false;
  }

  async function send(file: File) {
    try {
      const { bytes } = await runner.run<{ bytes: number }>(callOf(file), (progress) => follow(file, progress));
      parts.delete(file);
      outcome.complete++;
      outcome.bytes += bytes;
      failuresInARow = 0;
    } catch (e) {
      if (stoppedFrom(e)) {
        outcome.stopped = true;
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
  await Promise.all(Array.from({ length: PARALLEL_FILES }, sendNextFiles));
  return outcome;
}

export function leftOutNote(verb: "save" | "upload", count: number): string {
  if (count === 0) return "";
  return ` The app did not ${verb} ${count === 1 ? "1 link or special item" : `${count} links or special items`}.`;
}

interface Report {
  action: "download" | "upload";
  name: string;
  /** The number of files in the folder. */
  count: number;
  /** Tells which files are complete. */
  done: string;
  /** The sentence about the items that are not files. */
  note: string;
}

function failureText({ action, name, count }: Report, note: string, { complete, failed, firstFailure, stopped }: Outcome): string {
  const notTried = count - complete - failed;
  const end = notTried > 0 && !stopped
    ? ` The app stopped after ${MAX_FAILURES_IN_A_ROW} failures in a row and did not try ${counted(notTried, "file")}.`
    : "";
  return `Could not ${action} ${failed} of ${counted(count, "file")} from "${name}".${end}${note} The first failure is ${firstFailure}`;
}

export function reportOutcome(report: Report, outcome: Outcome): void {
  const { action, name, note } = report;
  const done = note ? `${report.done}.${note}` : report.done;
  const showsDone = outcome.stopped || outcome.complete > 0 || outcome.failed === 0;
  if (outcome.stopped) reportTransferError(`${action} of "${name}"`, new TransferStopped(done));
  else if (showsDone) reportSuccess(done);
  if (outcome.failed > 0) reportError(failureText(report, showsDone ? "" : note, outcome));
}
