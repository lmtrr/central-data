import { isTerminal } from "../../zeppelin/runState";
import { parseZeppelinDate } from "../../zeppelin/serverDate";
import type { ZeppelinParagraph, ZeppelinParagraphJob } from "../../zeppelin/types";
import type { createCellEdits } from "./cellEdits";
import type { Notebook } from "./notebook";

interface PolledRun { stamp: string; loading: boolean; needsResult: boolean }

const dateValue = (date: string) => parseZeppelinDate(date) ?? Date.parse(date);

/** Without a live connection, the app reads the result of each run that ended since the last poll. */
export function createPolledRuns(notebook: Notebook, edits: ReturnType<typeof createCellEdits>) {
  const { noteId, api, isDisposed, readRevision, handleError } = notebook;
  const polled = new Map<string, PolledRun>();

  async function fetchResult(pid: string, run: PolledRun) {
    run.loading = true;
    const atStart = edits.revs(pid);
    const revision = readRevision();
    try {
      const p = await api<ZeppelinParagraph>("zeppelin.paragraph.get", { noteId, paragraphId: pid });
      if (isDisposed() || revision !== readRevision() || polled.get(pid) !== run || p.id !== pid) return;
      run.needsResult = false;
      edits.applyResult(p, atStart);
    } catch (e) {
      if (!isDisposed() && revision === readRevision() && polled.get(pid) === run) handleError(pid, e);
    } finally {
      run.loading = false;
    }
  }

  function endedRun(job: ZeppelinParagraphJob, previous: ZeppelinParagraph | undefined): PolledRun {
    // A short run can start and finish between two polls with no status change.
    const stamp = `${job.status}:${job.started ?? ""}:${job.finished ?? ""}`;
    const known = polled.get(job.id);
    const changed = job.status !== previous?.status;
    if (known && known.stamp === stamp && !changed) return known;
    const last = previous?.dateFinished;
    const newer = !!last && !!job.finished && dateValue(job.finished) > dateValue(last);
    const run = { stamp, loading: false, needsResult: changed || !!known || newer };
    polled.set(job.id, run);
    return run;
  }

  /** Compares the jobs with the cells as they were before the poll. */
  function readEnded(jobs: ZeppelinParagraphJob[], before: ReadonlyMap<string, ZeppelinParagraph>) {
    for (const job of jobs) {
      if (!job.id || !isTerminal(job.status)) {
        polled.delete(job.id);
        continue;
      }
      const run = endedRun(job, before.get(job.id));
      if (run.needsResult && !run.loading) void fetchResult(job.id, run);
    }
  }

  return {
    readEnded,
    forget: (pid: string) => { polled.delete(pid); },
    forgetAll: () => polled.clear(),
    keepOnly(ids: ReadonlyMap<string, unknown>) {
      for (const pid of polled.keys()) if (!ids.has(pid)) polled.delete(pid);
    },
  };
}
