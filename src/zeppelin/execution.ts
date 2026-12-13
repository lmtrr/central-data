import { isExecuting, isTerminal, parseZeppelinDate } from "./helpers";
import type { ZeppelinParagraph } from "./types";

const CHECK_MS = 3000;
const MAX_FAILED_CHECKS = 3;
const START_TIMEOUT_MS = 60000;
const RUN_LIMIT = 100;

export interface RunRecord {
  id: string;
  status: string;
  started: string;
  finished: string;
  duration: number;
}

export function recordRuns(previous: RunRecord[], cells: ZeppelinParagraph[]) {
  const latest = new Map<string, RunRecord>();
  for (const run of previous) if (!latest.has(run.id)) latest.set(run.id, run);
  const records: RunRecord[] = [];
  const ids = new Set<string>();
  for (const cell of cells) {
    ids.add(cell.id);
    const last = latest.get(cell.id);
    // Polling can report a new status before Zeppelin sends the new timestamps.
    if (!cell.dateFinished || !cell.dateStarted || (last?.started === cell.dateStarted &&
      last.finished === cell.dateFinished)) continue;
    const duration = executionTime(cell);
    if (duration == null) continue;
    records.push({ id: cell.id, status: cell.status!, started: cell.dateStarted, finished: cell.dateFinished, duration });
  }
  if (!records.length && previous.every(run => ids.has(run.id))) return previous;
  const kept = previous.filter(run => ids.has(run.id));
  return [...records, ...kept].sort((a, b) =>
    (parseZeppelinDate(b.finished) ?? Date.parse(b.finished)) - (parseZeppelinDate(a.finished) ?? Date.parse(a.finished))
  ).slice(0, RUN_LIMIT);
}

export function executionTime(cell: ZeppelinParagraph) {
  if (!isTerminal(cell.status) || !cell.dateStarted || !cell.dateFinished) return null;
  const start = parseZeppelinDate(cell.dateStarted) ?? Date.parse(cell.dateStarted);
  const end = parseZeppelinDate(cell.dateFinished) ?? Date.parse(cell.dateFinished);
  return end >= start ? end - start : null;
}

// The run request only confirms submission. A previous run can still appear in a refresh.
export function watchRun(before: ZeppelinParagraph, check: () => Promise<ZeppelinParagraph>) {
  let resolve!: (status: string) => void;
  const promise = new Promise<string>(done => { resolve = done; });
  const started = Date.now();
  let active = false;
  let newerStart = false;
  let failedChecks = 0;
  let revision = 0;
  let done = false;
  let timer = setTimeout(poll, CHECK_MS);
  function finish(status: string) {
    done = true;
    clearTimeout(timer);
    resolve(status);
  }
  function observe(cell: ZeppelinParagraph) {
    if (done || cell.id !== before.id) return;
    revision++;
    failedChecks = 0;
    if (isExecuting(cell.status)) {
      active = true;
      if (before.dateStarted && cell.dateStarted && before.dateStarted !== cell.dateStarted) newerStart = true;
    }
    if (!isTerminal(cell.status)) return;
    if (newerStart && cell.dateStarted === before.dateStarted) return;
    const changed = (cell.dateStarted && cell.dateStarted !== before.dateStarted) ||
      (cell.dateFinished && cell.dateFinished !== before.dateFinished);
    if (active || changed || !isTerminal(before.status)) finish(cell.status!);
  }
  async function poll() {
    const requested = revision;
    try {
      const cell = await check();
      if (!done && requested === revision) observe(cell);
    } catch {
      if (!done && requested === revision && ++failedChecks >= MAX_FAILED_CHECKS) finish("UNKNOWN");
    }
    if (done) return;
    if (!active && Date.now() - started >= START_TIMEOUT_MS) return finish("UNKNOWN");
    timer = setTimeout(poll, CHECK_MS);
  }
  return { promise, observe, cancel: () => finish("ABORT") };
}
