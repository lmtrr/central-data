import { isExecuting, isTerminal, parseZeppelinDate } from "./helpers";
import type { ZeppelinParagraph } from "./types";

const CHECK_MS = 3000;
const START_TIMEOUT_MS = 60000;

export function executionTime(cell: ZeppelinParagraph) {
  if (!isTerminal(cell.status) || !cell.dateStarted || !cell.dateFinished) return null;
  const start = parseZeppelinDate(cell.dateStarted) ?? Date.parse(cell.dateStarted);
  const end = parseZeppelinDate(cell.dateFinished) ?? Date.parse(cell.dateFinished);
  return end >= start ? end - start : null;
}

// The run request only confirms submission. A previous run can still appear in a refresh.
export function watchRun(before: ZeppelinParagraph, check: () => Promise<ZeppelinParagraph>) {
  const { promise, resolve } = Promise.withResolvers<string>();
  const started = Date.now();
  let active = false;
  let done = false;
  let timer = setTimeout(poll, CHECK_MS);
  function finish(status: string) {
    done = true;
    clearTimeout(timer);
    resolve(status);
  }
  function observe(cell: ZeppelinParagraph) {
    if (done || cell.id !== before.id) return;
    if (isExecuting(cell.status)) active = true;
    if (!isTerminal(cell.status)) return;
    const changed = (cell.dateStarted && cell.dateStarted !== before.dateStarted) ||
      (cell.dateFinished && cell.dateFinished !== before.dateFinished);
    if (active || changed || !isTerminal(before.status)) finish(cell.status!);
  }
  async function poll() {
    try {
      const cell = await check();
      if (!done) observe(cell);
    } catch {
      if (!done) finish("UNKNOWN");
    }
    if (done) return;
    if (!active && Date.now() - started >= START_TIMEOUT_MS) return finish("UNKNOWN");
    timer = setTimeout(poll, CHECK_MS);
  }
  return { promise, observe, cancel: () => finish("ABORT") };
}
