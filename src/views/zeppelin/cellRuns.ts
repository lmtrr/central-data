import type { Connection } from "../../connections/types";
import { reportError, reportInfo } from "../../status";
import type { formEdits } from "../../zeppelin/forms";
import { cellTitle, hasCode } from "../../zeppelin/directive";
import { is404 } from "../../zeppelin/errors";
import { isExecuting, runFields } from "../../zeppelin/runState";
import type { ZeppelinParagraph } from "../../zeppelin/types";
import type { createCellConfigs } from "./cellConfigs";
import type { createCellEdits } from "./cellEdits";
import { createCellQueue } from "./cellQueue";
import { isDisabled } from "./CellStatus";
import { WAIT_FOR_RUN } from "./messages";
import type { Notebook } from "./notebook";
import type { createNoteForms } from "./noteForms";
import type { createNoteInterpreters } from "./noteInterpreters";
import { createNoteRun } from "./noteRun";
import { createRunRequests } from "./runRequests";
import { createRunStatus } from "./runStatus";
import { createServerTextCheck } from "./serverText";

const SILENT_FAILURE_MS = 1000;
const DISABLED_CELL = "This cell is disabled. Enable it in the menu of the cell.";
const CELL_CHANGED_DURING_SAVE = "The cell changed during save. Check the code and run it again.";

interface Options {
  conn: () => Connection;
  isVisible: () => boolean;
  edits: ReturnType<typeof createCellEdits>;
  configs: ReturnType<typeof createCellConfigs>;
  interpreters: ReturnType<typeof createNoteInterpreters>;
  noteForms: ReturnType<typeof createNoteForms>;
  forms: ReturnType<typeof formEdits>;
  /** Reads the note again, because it has other cells. */
  resync: () => void;
  /** Reads the status of the runs now if there is no live connection. */
  sync: () => void;
}

/** The runs of single cells, the queue of chosen cells, and Run all. */
export function createCellRuns(notebook: Notebook, options: Options) {
  const { noteId, api, cell: cellById, editor, patchCell, reload, session, isDisposed, dropOlderReads, readRevision, handleError } = notebook;
  const { conn, edits, configs, interpreters, noteForms, forms, sync } = options;

  const status = createRunStatus(notebook, options);
  const requests = createRunRequests(notebook, { edits, forms, interpreters, status });
  const serverText = createServerTextCheck(notebook, edits);
  const queue = createCellQueue(notebook, { edits, configs, interpreters, noteForms, serverText, requests, status });
  const noteRun = createNoteRun(notebook, { edits, configs, interpreters, noteForms, forms, serverText, status, watchStop });

  const submitting = new Set<string>();
  const cellPosts = new Map<string, Promise<unknown>>();
  const cancelling = new Set<string>();
  let stoppingAll = false;
  let stopRevision = 0;

  const isLocked = (p: ZeppelinParagraph) => isExecuting(p.status) || queue.has(p.id) || status.runAllCells().has(p.id);
  const isBusy = () => !!queue.current() || noteRun.isSubmitting() || submitting.size > 0 || status.running();
  const isStopping = () => stoppingAll || cancelling.size > 0;

  function watchStop() {
    const atStart = stopRevision;
    return () => isDisposed() || atStart !== stopRevision;
  }

  const canRun = (p: ZeppelinParagraph) => !queue.current() && !isExecuting(p.status) && !noteRun.isSubmitting() &&
    !submitting.has(p.id) && !stoppingAll && !cancelling.has(p.id);

  /** Saves the cell. Gives false if the cell that would run is not the cell that the user sees. */
  async function savesShownCell(pid: string, requested: string, isStopped: () => boolean) {
    // Zeppelin refuses the run if it gets the run before the change that enables the cell.
    await configs.settled(pid);
    if (!await interpreters.isSettled([requested]) || !await noteForms.save()) return false;
    if (!await edits.flush(pid) || !await serverText.ofCell(pid, CELL_CHANGED_DURING_SAVE) || isStopped()) return false;
    const current = cellById(pid);
    if (!current || isExecuting(current.status)) return false;
    if (isDisabled(current)) {
      reportInfo(DISABLED_CELL);
      return false;
    }
    if (!edits.drafts.has(pid) && (current.text ?? "") === requested && (editor(pid)?.text() ?? requested) === requested) return true;
    reportInfo(CELL_CHANGED_DURING_SAVE);
    return false;
  }

  function post(pid: string, requested: string): Promise<unknown> {
    status.polled.forget(pid);
    patchCell({ id: pid, status: "PENDING", results: null, dateStarted: null, dateFinished: null });
    // A reply to a request from before the run must not bring back the old status.
    dropOlderReads();
    const request = requests.post(pid);
    cellPosts.set(pid, request);
    void interpreters.checkDefault([requested], request);
    return request;
  }

  function showFailedPost(p: ZeppelinParagraph, started: number, e: unknown) {
    if (!handleError(p.id, e)) {
      patchCell({ id: p.id, status: "ERROR", results: { code: "ERROR", msg: [{ type: "TEXT", data: String(e) }] } });
      status.tellRunEnd({ title: cellTitle(p), status: "ERROR", started });
    }
    status.notifyWhenRunEnds();
  }

  /** Zeppelin can start the run although its answer does not arrive. */
  async function showsStartedRun(before: ZeppelinParagraph): Promise<boolean> {
    const revision = readRevision();
    try {
      const p = await api<ZeppelinParagraph>("zeppelin.paragraph.get", { noteId, paragraphId: before.id });
      if (p?.id !== before.id || (!isExecuting(p.status) && (p.dateStarted ?? null) === (before.dateStarted ?? null))) return false;
      if (revision === readRevision()) patchCell(runFields(p));
      return true;
    } catch {
      return false;
    }
  }

  async function start(p: ZeppelinParagraph, requested: string, started: number) {
    try {
      await post(p.id, requested);
    } catch (e) {
      if (is404(e) || !await showsStartedRun(p)) return showFailedPost(p, started, e);
    }
    dropOlderReads();
    status.joinRun(started, p.id);
    status.notifyWhenRunEnds();
    if (session()) void readSilentFailure(p.id);
    sync();
  }

  async function run(pid: string) {
    const p = cellById(pid);
    if (!p || !canRun(p)) return;
    if (isDisabled(p)) return reportInfo(DISABLED_CELL);
    const requested = editor(pid)?.text() ?? p.text ?? "";
    if (!hasCode(requested, p.config)) return reportInfo("The cell is empty.");
    submitting.add(pid);
    const started = Date.now();
    try {
      if (await savesShownCell(pid, requested, watchStop())) await start(p, requested, started);
    } catch (e) {
      if (handleError(pid, e)) status.notifyWhenRunEnds();
      else reportError(`The run did not start. ${e}`);
    } finally {
      cellPosts.delete(pid);
      submitting.delete(pid);
    }
  }

  /** Zeppelin sends no event when the run of a failed cell fails before it starts. */
  async function readSilentFailure(pid: string) {
    const isWaiting = () => !isDisposed() && cellById(pid)?.status === "PENDING";
    await new Promise(resolve => setTimeout(resolve, SILENT_FAILURE_MS));
    if (!isWaiting()) return;
    try {
      const p = await api<ZeppelinParagraph>("zeppelin.paragraph.get", { noteId, paragraphId: pid });
      if (!isWaiting() || p?.id !== pid || p.status !== "ERROR") return;
      patchCell(runFields(p));
      status.notifyWhenRunEnds();
    } catch (e) {
      if (!isDisposed()) handleError(pid, e);
    }
  }

  /** Tells if the queue waits for this cell. The server gets the cancel request only after the run request. */
  async function stopsQueueAt(pid: string) {
    if (!queue.isAt(pid)) return true;
    queue.stop();
    if (!queue.isWaiting()) return false;
    await queue.submission()?.catch(() => undefined);
    return true;
  }

  async function cancel(pid: string) {
    if (cancelling.has(pid) || stoppingAll) return;
    cancelling.add(pid);
    // The end of the run can arrive before the reply, and then the queue is gone.
    const stopsQueue = queue.isAt(pid);
    try {
      await cellPosts.get(pid)?.catch(() => undefined);
      if (stoppingAll || !await stopsQueueAt(pid) || stoppingAll) return;
      await api("zeppelin.paragraph.cancel", { noteId, paragraphId: pid });
      if (stopsQueue) queue.checkpoint();
      reload();
    } catch (e) {
      if (!handleError(pid, e)) reportError(e);
    } finally {
      cancelling.delete(pid);
      if (queue.isAt(pid)) queue.stopWaiting();
    }
  }

  function toggle(p: ZeppelinParagraph) {
    if (isExecuting(p.status)) void cancel(p.id);
    else void run(p.id);
  }

  async function runCells(chosen: ZeppelinParagraph[]) {
    if (isBusy() || isStopping()) return reportInfo(WAIT_FOR_RUN);
    await queue.run(chosen);
  }

  async function runAll() {
    if (noteRun.isSubmitting()) return;
    if (isBusy() || isStopping()) return reportInfo(WAIT_FOR_RUN);
    await noteRun.run();
  }

  async function stopAll() {
    if (stoppingAll) return;
    stoppingAll = true;
    stopRevision++;
    const stopsQueue = queue.current() !== undefined;
    if (stopsQueue) queue.stop();
    try {
      await Promise.allSettled([queue.submission(), noteRun.submission(), ...cellPosts.values()]);
      await api("zeppelin.note.stopAll", { noteId });
      if (stopsQueue) queue.checkpoint();
      sync();
      reload();
    } catch (e) {
      reportError(e);
    } finally {
      stoppingAll = false;
      if (stopsQueue) queue.stopWaiting();
    }
  }

  return {
    runningCount: status.runningCount,
    running: status.running,
    progress: status.progress,
    queue: queue.current,
    interrupted: queue.interrupted,
    isLocked,
    isBusy,
    run,
    toggle,
    runCells,
    runAll,
    stopAll,
    stopQueue() {
      const id = queue.current()?.id;
      queue.stop();
      if (queue.isWaiting() && id) void cancel(id);
    },
    forgetInterrupted: () => queue.checkpoint(),
    endAll() {
      queue.stopWaiting();
      status.endAll();
    },
    applyJobs: status.applyJobs,
    setProgress: status.setProgress,
    observeCell(p: ZeppelinParagraph) {
      queue.observeCell(p);
      requests.checkOtherRun(p);
    },
    observeNote(all: ZeppelinParagraph[]) {
      status.polled.forgetAll();
      queue.observeNote(all);
    },
    observeRemoval(pid: string) {
      if (queue.isAt(pid)) queue.stopWaiting();
    },
    observeServerStatus: (isRunning: boolean) => status.applyServerRunning(isRunning),
    confirmRunning: status.confirmRunning,
    forgetOwnRuns: requests.forgetOwn,
    awaitsNotification: () => status.isAwaited() && conn().zeppelinNotify !== false,
    notifyWhenRunEnds: status.notifyWhenRunEnds,
  };
}
