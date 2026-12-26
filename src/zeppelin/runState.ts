import type { ZeppelinParagraph, ZeppelinParagraphJob } from "./types";

const TERMINAL = new Set(["FINISHED", "ERROR", "ABORT"]);

export function isExecuting(status: string | null | undefined): boolean {
  return status === "PENDING" || status === "RUNNING";
}

export function isTerminal(status: string | null | undefined): boolean {
  return TERMINAL.has((status ?? "").toUpperCase());
}

/** The part of a cell that a run changes. */
export function runFields({ id, status, results, dateUpdated, dateStarted, dateFinished }: ZeppelinParagraph) {
  return { id, status, results, dateUpdated, dateStarted, dateFinished };
}

/** The progress of the first cell that runs, in percent. */
export function runProgress(jobs: ZeppelinParagraphJob[]): number | null {
  const progress = jobs.find((j) => j.status === "RUNNING")?.progress?.trim();
  return progress && /^\d+(\.\d+)?$/.test(progress) ? Math.round(Number(progress)) : null;
}
