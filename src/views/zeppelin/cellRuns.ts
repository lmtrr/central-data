import { batch as inOneUpdate, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import type { Connection } from "../../connections/types";
import { counted } from "../../format";
import { reportError, reportInfo, reportSuccess, trackTask } from "../../status";
import { watchRun } from "../../zeppelin/execution";
import type { formEdits, FormValues } from "../../zeppelin/forms";
import { cellTitle, hasCode, is404, isExecuting, isTerminal, noteStatus } from "../../zeppelin/helpers";
import { changesWithDefault, usesNoteDefault } from "../../zeppelin/interpreters";
import { learnFromJobs, serverKey } from "../../zeppelin/serverClock";
import type { ZeppelinNoteJobs, ZeppelinParagraph } from "../../zeppelin/types";
import { isDisabled } from "./CellStatus";
import type { createCellConfigs } from "./cellConfigs";
import type { createCellEdits } from "./cellEdits";
import type { Notebook } from "./notebook";
import type { createNoteForms } from "./noteForms";
import type { createNoteInterpreters, DefaultGroup } from "./noteInterpreters";
import { createPolledRuns } from "./polledRuns";
import { createQueueMemory } from "./queueMemory";
import { createRunAllCells } from "./runAllCells";
import { notifyRun, type EndedRun } from "./runNotification";

const PERCENT_MAX = 100;
const RUNNING_RETRY_MS = 3000;
const SILENT_FAILURE_MS = 1000;
const DISABLED_CELL = "This cell is disabled. Enable it in the menu of the cell.";
const WAIT_FOR_RUN = "Wait for the current run to finish.";
const CELL_CHANGED_DURING_SAVE = "The cell changed during save. Check the code and run it again.";
const NOTE_CHANGED_DURING_SAVE = "The notebook changed during save. Check the cells before running again.";
const QUEUE_CELL_CHANGED = "Queue stopped. A cell changed or could not be saved.";
const QUEUE_ENDS: Record<string, string> = {
  ERROR: "The cell failed.",
  ABORT: "The run of the cell was stopped.",
  UNKNOWN: "The server did not tell how the run ended.",
};

interface Queue { index: number; total: number; id: string; planned: ReadonlySet<string> }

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
  const {
    noteId, tabKey, api, note, setNote, cells, ids, cell: cellById, editor, patchCell, select, reload, session, isDisposed,
    readRevision, dropOlderReads, handleError,
  } = notebook;
  const { conn, isVisible, edits, configs, interpreters, noteForms, forms, resync, sync } = options;
  const { drafts } = edits;
  const { groups, defaultGroup } = interpreters;

  const runningCount = createMemo(() => cells().filter((p) => isExecuting(p.status)).length);
  const [serverRunning, setServerRunning] = createSignal(false);
  let runningRequests = 0;
  let runningApplied = 0;
  let runningRetry: ReturnType<typeof setTimeout> | undefined;
  const running = () => serverRunning() || runningCount() > 0;
  const [progress, setProgress] = createSignal<{ id: string; percent: number } | null>(null);
  const polled = createPolledRuns(notebook, edits);
  // The run that ends with a notification.
  let awaitedRun: { started: number; ids: string[] } | undefined;

  const submitting = new Set<string>();
  const cellPosts = new Map<string, Promise<unknown>>();
  // The cells that this app started and that did not end yet. Run all has its own list.
  const ownRuns = new Set<string>();
  const cancelling = new Set<string>();
  const [runAllCells, setRunAllCells] = createRunAllCells(cells);
  let submittingAll = false;
  let stoppingAll = false;
  let stopRevision = 0;

  const { interrupted, checkpoint } = createQueueMemory(tabKey);
  const [queue, setQueue] = createSignal<Queue>();
  let watcher: ReturnType<typeof watchRun> | undefined;
  let submission: Promise<unknown> | undefined;
  let stopping = false;

  onCleanup(() => {
    clearTimeout(runningRetry);
    stopping = true;
    watcher?.cancel();
  });

  createEffect(() => {
    const current = progress();
    if (current && !isExecuting(cellById(current.id)?.status)) setProgress(null);
  });

  trackTask(() => {
    if (!running()) return null;
    const percent = progress()?.percent;
    return {
      label: `Running ${Math.max(runningCount(), 1)}/${cells().length} · ${noteTitle()}`,
      progress: percent == null ? undefined : percent / PERCENT_MAX,
    };
  });

  const tellRunEnd = (run: EndedRun) => void notifyRun(conn(), isVisible, run);
  const noteTitle = () => note()?.name ?? "note";
  const isLocked = (p: ZeppelinParagraph) => isExecuting(p.status) || !!queue()?.planned.has(p.id) || runAllCells().has(p.id);
  const isBusy = () => !!queue() || submittingAll || submitting.size > 0 || running();

  /** No event tells the end of the runs of a deleted note. */
  function endAll() {
    watcher?.cancel();
    applyServerRunning(false);
    const n = note();
    if (!n?.paragraphs.some((p) => isExecuting(p.status))) return;
    setNote({ ...n, paragraphs: n.paragraphs.map((p) => (isExecuting(p.status) ? { ...p, status: "ABORT" } : p)) });
  }

  /** The other client can have changed the default before it started the run. */
  function checkOtherRun(cell: ZeppelinParagraph) {
    const { id, status, text } = cell;
    const starts = isExecuting(status) && !isExecuting(cellById(id)?.status);
    const isOwn = ownRuns.has(id) || runAllCells().has(id);
    if (isTerminal(status)) ownRuns.delete(id);
    if (starts && !isOwn && usesNoteDefault(text ?? "")) interpreters.checkAfterOtherRun();
  }

  /** Without a live connection, the app does not know the changes of other clients. */
  async function showsServerText(read: () => Promise<ZeppelinParagraph[]>, changedDuringRead: string) {
    if (session()) return true;
    const atStart = edits.snapshot();
    const changed = (await read()).filter(cell => cellById(cell.id) && (cellById(cell.id)!.text ?? "") !== (cell.text ?? ""));
    if (isDisposed()) return false;
    if (!changed.length) return true;
    // The answer can be older than an edit that the app saved during the read.
    const unseen = changed.filter(cell => edits.isSameAs(atStart, cell.id));
    if (!unseen.length) {
      reportInfo(changedDuringRead);
      return false;
    }
    unseen.forEach(edits.takeUnseenText);
    select(unseen[0].id);
    reportInfo("Another client changed the cell. Check the code and run it again.");
    return false;
  }

  async function readCell(pid: string) {
    const cell = await api<ZeppelinParagraph>("zeppelin.paragraph.get", { noteId, paragraphId: pid });
    return cell?.id === pid ? [cell] : [];
  }

  function applyJobs(jobs: ZeppelinNoteJobs) {
    applyServerRunning(jobs.isRunning);
    learnFromJobs(serverKey(conn()), jobs);
    const n = note();
    if (!n) return;
    const { progress } = noteStatus(jobs.paragraphs, jobs.isRunning);
    const localIds = n.paragraphs.map((p) => p.id);
    const serverIds = jobs.paragraphs.map((j) => j.id);
    const same = serverIds.length === localIds.length && serverIds.every((id, i) => id === localIds[i]);
    const byId = new Map(jobs.paragraphs.map((j) => [j.id, j]));
    polled.keepOnly(byId);
    const before = new Map(n.paragraphs.map((p) => [p.id, p]));
    setNote({
      ...n,
      paragraphs: n.paragraphs.map((p) => {
        const j = byId.get(p.id);
        if (!j || j.status == null || j.status === p.status) return p;
        return { ...p, status: j.status, dateStarted: null, dateFinished: null };
      }),
    });
    const runningId = jobs.paragraphs.find((j) => j.status === "RUNNING")?.id;
    setProgress(runningId && progress != null ? { id: runningId, percent: progress } : null);
    if (!same) {
      resync();
      return;
    }
    polled.readEnded(jobs.paragraphs, before);
    notifyWhenRunEnds();
  }

  function notifyWhenRunEnds() {
    if (!awaitedRun || running()) return;
    setRunAllCells(new Map());
    const { started, ids } = awaitedRun;
    awaitedRun = undefined;
    if (!ids.some(id => cellById(id))) return;
    tellRunEnd({ title: noteTitle(), status: endStatus(ids), started });
  }

  function endStatus(ids: string[]) {
    const statuses = ids.map(id => cellById(id)?.status);
    return ["ERROR", "ABORT"].find(status => statuses.includes(status)) ?? "FINISHED";
  }

  // An answer to an older request must not replace a newer status.
  function applyServerRunning(isRunning: boolean, request = ++runningRequests) {
    if (request < runningApplied) return;
    runningApplied = request;
    setServerRunning(isRunning);
  }

  async function checkServerRunning() {
    clearTimeout(runningRetry);
    const request = ++runningRequests;
    try {
      const jobs = await api<ZeppelinNoteJobs>("zeppelin.note.jobs", { noteId });
      if (isDisposed()) return;
      applyServerRunning(jobs.isRunning, request);
      notifyWhenRunEnds();
    } catch {
      // A note without a run can send no more events, so the check must start again here.
      if (!isDisposed() && session() && (serverRunning() || awaitedRun)) runningRetry = setTimeout(() => void checkServerRunning(), RUNNING_RETRY_MS);
    }
  }

  function postRun(pid: string): Promise<unknown> {
    const cell = cellById(pid);
    const params = cell && forms.params(cell);
    ownRuns.add(pid);
    const post = api("zeppelin.paragraph.run", { noteId, paragraphId: pid, ...(params && { params }) });
    return post.then(() => { if (params) takeSentForms(pid, params); }, (e) => {
      ownRuns.delete(pid);
      throw e;
    });
  }

  function takeSentForms(pid: string, params: FormValues) {
    const cell = cellById(pid);
    if (!cell) return;
    // A read that started before the run can have the old values.
    dropOlderReads();
    inOneUpdate(() => {
      patchCell({ id: pid, settings: { ...cell.settings, params } });
      forms.accepted(cell, params);
    });
  }

  async function runParagraph(pid: string) {
    const p = cells().find((x) => x.id === pid);
    if (!p || queue() || isExecuting(p.status) || submittingAll || submitting.has(pid) || stoppingAll || cancelling.has(pid)) return;
    if (isDisabled(p)) return reportInfo(DISABLED_CELL);
    const requested = editor(pid)?.text() ?? p.text ?? "";
    if (!hasCode(requested, p.config)) return reportInfo("The cell is empty.");
    const beforeStop = stopRevision;
    submitting.add(pid);
    const started = Date.now();
    let sent = false;
    try {
      // Zeppelin refuses the run if it gets the run before the change that enables the cell.
      await configs.settled(pid);
      if (!await interpreters.isSettled([requested]) || !await noteForms.save()) return;
      if (!await edits.flush(pid) || !await showsServerText(() => readCell(pid), CELL_CHANGED_DURING_SAVE) || isDisposed() || beforeStop !== stopRevision) return;
      const current = cellById(pid);
      if (!current || isExecuting(current.status)) return;
      if (isDisabled(current)) return reportInfo(DISABLED_CELL);
      if (drafts.has(pid) || (current.text ?? "") !== requested || (editor(pid)?.text() ?? requested) !== requested) {
        return reportInfo(CELL_CHANGED_DURING_SAVE);
      }
      polled.forget(pid);
      patchCell({ id: pid, status: "PENDING", results: null, dateStarted: null, dateFinished: null });
      // A reply to a request from before the run must not bring back the old status.
      dropOlderReads();
      sent = true;
      const post = postRun(pid);
      cellPosts.set(pid, post);
      void interpreters.checkDefault([requested], post);
      await post;
      dropOlderReads();
      // Runs that overlap give one notification.
      awaitedRun = { started: awaitedRun?.started ?? started, ids: [...(awaitedRun?.ids ?? []), pid] };
      notifyWhenRunEnds();
      if (session()) void readSilentFailure(pid);
      sync();
    } catch (e) {
      if (handleError(pid, e)) return notifyWhenRunEnds();
      if (!sent) return reportError(`The run did not start. ${e}`);
      patchCell({ id: pid, status: "ERROR", results: { code: "ERROR", msg: [{ type: "TEXT", data: String(e) }] } });
      tellRunEnd({ title: cellTitle(p), status: "ERROR", started });
      notifyWhenRunEnds();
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
      patchCell({ id: pid, status: p.status, results: p.results, dateUpdated: p.dateUpdated, dateStarted: p.dateStarted, dateFinished: p.dateFinished });
      notifyWhenRunEnds();
    } catch (e) {
      if (!isDisposed()) handleError(pid, e);
    }
  }

  function toggleRun(p: ZeppelinParagraph) {
    if (isExecuting(p.status)) void cancelParagraph(p.id);
    else void runParagraph(p.id);
  }

  async function cancelParagraph(pid: string) {
    if (cancelling.has(pid) || stoppingAll) return;
    cancelling.add(pid);
    // The end of the run can arrive before the reply, and then the queue is gone.
    const stopsQueue = queue()?.id === pid;
    try {
      const post = cellPosts.get(pid);
      if (post) await post.catch(() => undefined);
      if (stoppingAll) return;
      if (queue()?.id === pid) {
        stopping = true;
        if (!watcher) return;
        await submission?.catch(() => undefined);
        if (stoppingAll) return;
      }
      await api("zeppelin.paragraph.cancel", { noteId, paragraphId: pid });
      if (stopsQueue) checkpoint();
      reload();
    } catch (e) {
      if (handleError(pid, e)) return;
      reportError(e);
    } finally {
      cancelling.delete(pid);
      if (queue()?.id === pid) watcher?.cancel();
    }
  }

  async function runCells(chosen: ZeppelinParagraph[]) {
    if (isBusy() || stoppingAll || cancelling.size) return reportInfo(WAIT_FOR_RUN);
    const plan = chosen.filter(p => p.config?.enabled !== false).map(p => ({
      id: p.id, text: editor(p.id)?.text() ?? p.text ?? "", config: p.config,
    })).filter(p => hasCode(p.text, p.config));
    if (!plan.length) return reportInfo("No enabled cells with code to run.");
    if (plan.some(p => drafts.reviews().has(p.id))) return reportInfo("Resolve the selected drafts first.");
    const layout = ids();
    const planned = new Set(plan.map(p => p.id));
    const started = Date.now();
    const notifyEnd = (status: string) => tellRunEnd({ title: noteTitle(), status, started });
    stopping = false;
    try {
      setQueue({ index: 0, total: plan.length, id: plan[0].id, planned });
      if (!await interpreters.isSettled(plan.map(p => p.text)) || !await noteForms.save()) return;
      const startDefault = defaultGroup();
      for (const [index, { id, text }] of plan.entries()) {
        if (ids() !== layout) {
          notifyEnd("ABORT");
          return reportInfo("Queue stopped. The notebook order changed.");
        }
        setQueue({ index, total: plan.length, id, planned });
        await configs.settled(id);
        const saved = await edits.flush(id);
        if (saved && !await showsServerText(() => readCell(id), QUEUE_CELL_CHANGED)) return notifyEnd("ABORT");
        if (saved && !stopping && startDefault && usesNoteDefault(text)) await interpreters.updateDefault();
        if (stopping || isDisposed()) return;
        if (plan.slice(index).some(p => changesWithDefault(p.text, startDefault, defaultGroup(), groups()))) {
          notifyEnd("ABORT");
          return reportInfo(`Queue stopped. The default interpreter of the note changed to ${defaultGroup()}.`);
        }
        const cell = cellById(id);
        if (ids() !== layout || !saved || !cell || drafts.has(id) || (cell.text ?? "") !== text || cell.config?.enabled === false || isExecuting(cell.status)) {
          notifyEnd("ABORT");
          return reportInfo(QUEUE_CELL_CHANGED);
        }
        watcher = watchRun(cell, async () => {
          const current = watcher;
          const revision = readRevision();
          const p = await api<ZeppelinParagraph>("zeppelin.paragraph.get", { noteId, paragraphId: id });
          if (p.id !== id) throw new Error("The server returned another cell.");
          if (current === watcher && !stopping && revision === readRevision()) {
            patchCell({ id, status: p.status, settings: p.settings, results: p.results, dateUpdated: p.dateUpdated, dateStarted: p.dateStarted, dateFinished: p.dateFinished });
          }
          return p;
        });
        checkpoint(id);
        submission = postRun(id);
        await submission;
        submission = undefined;
        watcher.accepted();
        const status = await watcher.promise;
        if (stopping || isDisposed()) return;
        if (status !== "UNKNOWN") checkpoint();
        if (status !== "FINISHED") {
          // The watcher also stops when another user removes the cell.
          if (cellById(id)) notifyEnd(status);
          return reportError(`Queue stopped at cell ${ids().indexOf(id) + 1}. ${QUEUE_ENDS[status] ?? QUEUE_ENDS.UNKNOWN}`);
        }
        watcher = undefined;
      }
      reportSuccess(`Finished ${counted(plan.length, "cell")}`);
      notifyEnd("FINISHED");
    } catch (error) {
      if (!stopping && !isDisposed() && !is404(error)) notifyEnd("ERROR");
      reportError(error);
    } finally {
      watcher?.cancel();
      watcher = undefined;
      submission = undefined;
      setQueue(undefined);
    }
  }

  async function runAll() {
    if (submittingAll) return;
    if (isBusy() || stoppingAll || cancelling.size) return reportInfo(WAIT_FOR_RUN);
    submittingAll = true;
    try {
      const beforeStop = stopRevision;
      const plan = cells().map(p => ({
        id: p.id, text: editor(p.id)?.text() ?? p.text ?? "", disabled: p.config?.enabled === false,
      }));
      setRunAllCells(new Map(cells().filter((p, i) => !isDisabled(p) && hasCode(plan[i].text, p.config)).map(p => [p.id, p])));
      await configs.settled();
      const texts = plan.filter(p => !p.disabled).map(p => p.text);
      if (!await interpreters.isSettled(texts) || !await noteForms.save()) return;
      const saved = await Promise.all(plan.map(p => edits.flush(p.id)));
      if (isDisposed() || beforeStop !== stopRevision) return;
      if (running()) return reportInfo(WAIT_FOR_RUN);
      if (!saved.every(Boolean) || edits.dirtyIds().size) {
        return reportInfo("Run all did not start. Save or resolve the edited cells first.");
      }
      const before = defaultGroup();
      const known = groups();
      let serverDefault: DefaultGroup;
      const readCells = async () => {
        const { cells, group } = await interpreters.readNote();
        serverDefault = group;
        return cells;
      };
      if (!await showsServerText(readCells, NOTE_CHANGED_DURING_SAVE) || isDisposed() || beforeStop !== stopRevision) return;
      const current = cells();
      if (current.length !== plan.length || plan.some(({ id, text, disabled }, i) =>
        current[i].id !== id || (current[i].text ?? "") !== text || (editor(id)?.text() ?? text) !== text ||
        (current[i].config?.enabled === false) !== disabled)) {
        return reportInfo(NOTE_CHANGED_DURING_SAVE);
      }
      // The run of a note cannot send form values. The server would use the saved values.
      const changedForms = current.findIndex(p => !isDisabled(p) && forms.isChanged(p));
      if (changedForms >= 0) {
        select(current[changedForms].id);
        return reportInfo(`Run all did not start. Cell ${changedForms + 1} has changed form values. ` +
          "Run this cell first, or set the old values again.");
      }
      const started = Date.now();
      submission = api("zeppelin.note.runAll", { noteId });
      if (!serverDefault) void interpreters.checkDefault(texts, submission);
      await submission;
      submission = undefined;
      interpreters.tellChangedDefault(texts, before, serverDefault, known);
      if (isDisposed() || beforeStop !== stopRevision) return;
      awaitedRun = { started, ids: plan.filter(p => !p.disabled).map(p => p.id) };
      await readFirstJobs();
    } catch (e) {
      reportError(e);
    } finally {
      submission = undefined;
      submittingAll = false;
      if (!awaitedRun) setRunAllCells(new Map());
    }
  }

  /** The reply to the run request can arrive before the first running event. */
  async function readFirstJobs() {
    const revision = readRevision();
    try {
      const jobs = await api<ZeppelinNoteJobs>("zeppelin.note.jobs", { noteId });
      if (isDisposed()) return;
      if (revision === readRevision()) {
        applyJobs(jobs);
        // An answer with other cells does not end the run.
        if (!awaitedRun || running()) return;
      }
    } catch (e) {
      if (isDisposed()) return;
      if (!session()) throw e;
    }
    // Without a live connection, the sync tick reads the status again.
    if (session()) await checkServerRunning();
  }

  async function stopAll() {
    if (stoppingAll) return;
    stoppingAll = true;
    stopRevision++;
    const stopsQueue = queue() !== undefined;
    if (stopsQueue) stopping = true;
    try {
      if (submission) await submission.catch(() => undefined);
      if (cellPosts.size) await Promise.allSettled(cellPosts.values());
      await api("zeppelin.note.stopAll", { noteId });
      if (stopsQueue) checkpoint();
      sync();
      reload();
    } catch (e) {
      reportError(e);
    } finally {
      stoppingAll = false;
      if (stopping) watcher?.cancel();
    }
  }

  return {
    runningCount,
    running,
    progress,
    queue,
    interrupted,
    isLocked,
    isBusy,
    run: runParagraph,
    toggle: toggleRun,
    runCells,
    runAll,
    stopAll,
    stopQueue() {
      const id = queue()?.id;
      stopping = true;
      if (watcher && id) void cancelParagraph(id);
    },
    forgetInterrupted: () => checkpoint(),
    endAll,
    applyJobs,
    setProgress,
    observeCell(p: ZeppelinParagraph) {
      watcher?.observe(p);
      checkOtherRun(p);
    },
    observeNote(all: ZeppelinParagraph[]) {
      polled.forgetAll();
      const queued = queue();
      if (!queued || !watcher) return;
      const current = all.find(p => p.id === queued.id);
      if (current) watcher.observe(current);
      else watcher.cancel();
    },
    observeRemoval(pid: string) {
      if (pid === queue()?.id) watcher?.cancel();
    },
    observeServerStatus: (isRunning: boolean) => applyServerRunning(isRunning),
    /** A run can end while the live connection opens. Then no status event arrives. */
    confirmRunning() {
      if (serverRunning() || awaitedRun) void checkServerRunning();
    },
    /** A run can end while there is no live connection. */
    forgetOwnRuns: () => ownRuns.clear(),
    awaitsNotification: () => !!awaitedRun && conn().zeppelinNotify !== false,
    notifyWhenRunEnds,
  };
}
