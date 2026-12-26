import { formatDuration } from "../format";
import { isExecuting, isTerminal } from "./runState";
import { parseZeppelinDate } from "./serverDate";
import type { ZeppelinParagraph } from "./types";

const CHECK_MS = 3000;
const MAX_FAILED_CHECKS = 3;
const START_TIMEOUT_MS = 60000;
const RUN_LIMIT = 100;
const SECOND_MS = 1000;
const SECONDS_PER_MINUTE = 60;

export interface RunRecord {
  id: string;
  status: string;
  started: string;
  finished: string;
  duration: number;
}

export function readRunHistory(key: string): RunRecord[] | undefined {
  const raw = localStorage.getItem(key);
  if (raw == null) return;
  const entries = JSON.parse(raw);
  if (!Array.isArray(entries) || entries.length > RUN_LIMIT) throw new Error("Invalid run history");
  return entries.map(entry => {
    const { id, status, started, finished } = entry;
    if (![id, status, started, finished].every(value => typeof value === "string")) throw new Error("Invalid run entry");
    const duration = executionTime({ id, status, dateStarted: started, dateFinished: finished });
    if (duration == null) throw new Error("Invalid run times");
    return { id, status, started, finished, duration };
  });
}

function timestamp(value?: string | null) {
  return value ? parseZeppelinDate(value) ?? Date.parse(value) : NaN;
}

// A saved history can have another date format than the cells.
const runKey = (id: string, started: string, finished: string) => JSON.stringify([id, timestamp(started), timestamp(finished)]);

export function recordRuns(previous: RunRecord[], cells: ZeppelinParagraph[]) {
  const attempts = new Set(previous.map(run => runKey(run.id, run.started, run.finished)));
  const records: RunRecord[] = [];
  const ids = new Set<string>();
  for (const cell of cells) {
    ids.add(cell.id);
    // Polling can report a new status before Zeppelin sends the new timestamps.
    if (!cell.dateFinished || !cell.dateStarted || attempts.has(runKey(cell.id, cell.dateStarted, cell.dateFinished))) continue;
    const duration = executionTime(cell);
    if (duration == null) continue;
    records.push({ id: cell.id, status: cell.status!, started: cell.dateStarted, finished: cell.dateFinished, duration });
  }
  if (!records.length && previous.every(run => ids.has(run.id))) return previous;
  const kept = previous.filter(run => ids.has(run.id));
  return [...records, ...kept].sort((a, b) => timestamp(b.finished) - timestamp(a.finished)).slice(0, RUN_LIMIT);
}

/** Zeppelin gives the times of a run in whole seconds. */
export const formatRunTime = (ms: number) => (ms === 0 ? "< 1 s" : formatDuration(ms));

/** The time of a run that continues, in whole seconds. */
export function formatElapsed(ms: number): string {
  const seconds = Math.floor(ms / SECOND_MS);
  return seconds < SECONDS_PER_MINUTE ? `${seconds} s` : formatDuration(seconds * SECOND_MS);
}

/** The local time when the view saw the cell start. The start of an "unseen" run is not known. */
export type RunStart = number | "idle" | "unseen";

// The clock of the server can have another time zone, so its dates cannot give the time of a run that continues.
export function nextRunStart(last: RunStart | undefined, status: string | null | undefined): RunStart {
  if (status !== "RUNNING") return "idle";
  return last === "idle" ? Date.now() : last ?? "unseen";
}

export function executionTime(cell: ZeppelinParagraph) {
  if (!isTerminal(cell.status) || !cell.dateStarted || !cell.dateFinished) return null;
  const start = timestamp(cell.dateStarted);
  const end = timestamp(cell.dateFinished);
  return end >= start ? end - start : null;
}

// The run request only confirms submission. A previous run can still appear in a refresh.
export function watchRun(before: ZeppelinParagraph, check: () => Promise<ZeppelinParagraph>) {
  let resolve!: (status: string) => void;
  const promise = new Promise<string>(done => { resolve = done; });
  let active = false;
  let isAccepted = false;
  let latestStart = timestamp(before.dateStarted);
  let newerStart = false;
  let failedChecks = 0;
  let revision = 0;
  let done = false;
  let timer = setTimeout(poll, CHECK_MS);
  const startDeadline = setTimeout(() => finish("UNKNOWN"), START_TIMEOUT_MS);
  function finish(status: string) {
    done = true;
    clearTimeout(startDeadline);
    clearTimeout(timer);
    resolve(status);
  }
  function observe(cell: ZeppelinParagraph) {
    if (done || cell.id !== before.id) return;
    const start = timestamp(cell.dateStarted);
    if (start < latestStart) return;
    if (Number.isFinite(start)) latestStart = start;
    revision++;
    failedChecks = 0;
    if (isExecuting(cell.status)) {
      clearTimeout(startDeadline);
      active = true;
      if (before.dateStarted && cell.dateStarted && before.dateStarted !== cell.dateStarted) newerStart = true;
    }
    if (!isTerminal(cell.status)) return;
    if (newerStart && cell.dateStarted === before.dateStarted) return;
    const changed = (cell.dateStarted && cell.dateStarted !== before.dateStarted) ||
      (cell.dateFinished && cell.dateFinished !== before.dateFinished);
    // A run that cannot start gets no start date. For example, its interpreter is not on the server.
    const couldNotStart = isAccepted && cell.status === "ERROR" && timestamp(cell.dateUpdated) > timestamp(before.dateUpdated);
    if (active || changed || couldNotStart || !isTerminal(before.status)) finish(cell.status!);
  }
  async function poll() {
    const requested = revision;
    try {
      const cell = await check();
      if (cell.id !== before.id) throw new Error("Unexpected paragraph");
      if (!done && requested === revision) observe(cell);
    } catch {
      if (!done && requested === revision && ++failedChecks >= MAX_FAILED_CHECKS) finish("UNKNOWN");
    }
    if (done) return;
    timer = setTimeout(poll, CHECK_MS);
  }
  return { promise, observe, accepted: () => { isAccepted = true; }, cancel: () => finish("ABORT") };
}
