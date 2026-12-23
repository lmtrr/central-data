import { counted } from "./format";
import { reportError, reportSuccess, updateTask } from "./status";
import {
  reportTransferError, stateOfFiles, stoppedFrom, TransferStopped, type TransferCall, type TransferRunner,
} from "./transfer";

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

/** Sends one file after the other. A file that fails does not stop the others. */
export async function transferFiles<File extends { relativePath: string[] }>(
  { files, label, runner, task, callOf }: FolderTransfer<File>,
): Promise<Outcome> {
  const outcome: Outcome = { complete: 0, bytes: 0, failed: 0, firstFailure: "", stopped: false };
  let failuresInARow = 0;
  for (const [index, file] of files.entries()) {
    updateTask(task, stateOfFiles(label, index, files.length));
    try {
      const { bytes } = await runner.run<{ bytes: number }>(callOf(file),
        (progress) => updateTask(task, stateOfFiles(label, index, files.length, progress)));
      outcome.complete++;
      outcome.bytes += bytes;
      failuresInARow = 0;
    } catch (e) {
      if (stoppedFrom(e)) return { ...outcome, stopped: true };
      outcome.failed++;
      outcome.firstFailure ||= `${file.relativePath.join("/")}: ${String(e)}`;
      if (++failuresInARow === MAX_FAILURES_IN_A_ROW) return outcome;
    }
  }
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
