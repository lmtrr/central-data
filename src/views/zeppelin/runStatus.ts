import { createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import type { Connection } from "../../connections/types";
import { trackTask } from "../../status";
import { isExecuting, noteStatus } from "../../zeppelin/runState";
import { learnFromJobs, serverKey } from "../../zeppelin/serverClock";
import type { ZeppelinNoteJobs } from "../../zeppelin/types";
import type { createCellEdits } from "./cellEdits";
import type { Notebook } from "./notebook";
import { createPolledRuns } from "./polledRuns";
import { createRunAllCells } from "./runAllCells";
import { notifyRun, type EndedRun } from "./runNotification";

const PERCENT_MAX = 100;
const RUNNING_RETRY_MS = 3000;

interface Options {
  conn: () => Connection;
  isVisible: () => boolean;
  edits: ReturnType<typeof createCellEdits>;
  /** Reads the note again, because it has other cells. */
  resync: () => void;
}

/** What the server tells about the runs of the note: the running cells, the progress, and the end. */
export function createRunStatus(notebook: Notebook, { conn, isVisible, edits, resync }: Options) {
  const { noteId, api, note, setNote, cells, cell: cellById, session, isDisposed, readRevision } = notebook;

  const runningCount = createMemo(() => cells().filter((p) => isExecuting(p.status)).length);
  const [serverRunning, setServerRunning] = createSignal(false);
  let runningRequests = 0;
  let runningApplied = 0;
  let runningRetry: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(runningRetry));
  const running = () => serverRunning() || runningCount() > 0;
  const [progress, setProgress] = createSignal<{ id: string; percent: number } | null>(null);
  const polled = createPolledRuns(notebook, edits);
  const [runAllCells, setRunAllCells] = createRunAllCells(cells);
  // The run that ends with a notification.
  let awaitedRun: { started: number; ids: string[] } | undefined;

  const noteTitle = () => note()?.name ?? "note";
  const tellRunEnd = (run: EndedRun) => void notifyRun(conn(), isVisible, run);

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

  // An answer to an older request must not replace a newer status.
  function applyServerRunning(isRunning: boolean, request = ++runningRequests) {
    if (request < runningApplied) return;
    runningApplied = request;
    setServerRunning(isRunning);
  }

  /** No event tells the end of the runs of a deleted note. */
  function endAll() {
    applyServerRunning(false);
    const n = note();
    if (!n?.paragraphs.some((p) => isExecuting(p.status))) return;
    setNote({ ...n, paragraphs: n.paragraphs.map((p) => (isExecuting(p.status) ? { ...p, status: "ABORT" } : p)) });
  }

  function endStatus(ids: string[]) {
    const statuses = ids.map(id => cellById(id)?.status);
    return ["ERROR", "ABORT"].find(status => statuses.includes(status)) ?? "FINISHED";
  }

  function notifyWhenRunEnds() {
    if (!awaitedRun || running()) return;
    setRunAllCells(new Map());
    const { started, ids } = awaitedRun;
    awaitedRun = undefined;
    if (!ids.some(id => cellById(id))) return;
    tellRunEnd({ title: noteTitle(), status: endStatus(ids), started });
  }

  function awaitRun(started: number, ids: string[]) {
    awaitedRun = { started, ids };
  }

  /** Runs that overlap give one notification. */
  function joinRun(started: number, pid: string) {
    awaitRun(awaitedRun?.started ?? started, [...(awaitedRun?.ids ?? []), pid]);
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

  return {
    runningCount, running, progress, setProgress, polled, runAllCells, setRunAllCells, noteTitle, tellRunEnd,
    applyServerRunning, endAll, applyJobs, readFirstJobs, awaitRun, joinRun, notifyWhenRunEnds,
    isAwaited: () => !!awaitedRun,
    /** A run can end while the live connection opens. Then no status event arrives. */
    confirmRunning() {
      if (serverRunning() || awaitedRun) void checkServerRunning();
    },
  };
}

export type RunStatus = ReturnType<typeof createRunStatus>;
