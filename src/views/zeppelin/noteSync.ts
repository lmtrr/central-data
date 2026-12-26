import { createSignal } from "solid-js";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { Connection } from "../../connections/types";
import { reportError, reportInfo } from "../../status";
import { is404 } from "../../zeppelin/errors";
import { reconcileNote } from "../../zeppelin/serverCopy";
import { applyLiveEvent, openLiveSession, type LiveEvent, type LiveSession } from "../../zeppelin/live";
import { learnOffsets, serverKey } from "../../zeppelin/serverClock";
import type { ZeppelinNote, ZeppelinNoteJobs } from "../../zeppelin/types";
import type { createCellEdits } from "./cellEdits";
import type { createCellMoves } from "./cellMoves";
import type { createCellRuns } from "./cellRuns";
import type { Notebook } from "./notebook";
import type { createNoteForms } from "./noteForms";
import type { createNoteInterpreters } from "./noteInterpreters";

type CellEvent = Extract<LiveEvent, { op: `PARAGRAPH${string}` }>;

const SYNC_MS = 3000;
const LIVE_RETRY_MS = 30000;
// Each notebook tab gets the same refusal. One message for each address is enough.
const toldOrigins = new Set<string>();

interface Options {
  conn: () => Connection;
  isVisible: () => boolean;
  edits: ReturnType<typeof createCellEdits>;
  runs: () => ReturnType<typeof createCellRuns>;
  moves: ReturnType<typeof createCellMoves>;
  noteForms: () => ReturnType<typeof createNoteForms>;
  interpreters: ReturnType<typeof createNoteInterpreters>;
  setError: (message: string | null) => void;
  /** The error tells that the server does not have the note. */
  isGone: (error: unknown) => boolean;
  showGone: () => void;
  /** The view tells the user that the server does not have the note. */
  isMissing: () => boolean;
  wasRead: () => void;
  /** Selects the cell if no cell is selected. */
  selectFirst: (pid: string | undefined) => void;
}

/** Keeps the note equal to the server, with the live connection or with regular reads. */
export function createNoteSync(notebook: Notebook, options: Options) {
  const { noteId, api, note, setNote, cells, isDisposed } = notebook;
  const {
    conn, isVisible, edits, runs, moves, noteForms, interpreters, setError, isGone, showGone, isMissing, wasRead, selectFirst,
  } = options;
  let live: LiveSession | null = null;
  // Undefined until the first attempt to connect ends.
  const [hasLive, setHasLive] = createSignal<boolean>();
  let revision = 0;
  let liveConnecting = false;
  let liveRetryAt = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  let syncInFlight = false;
  let needsSnapshot = false;
  let resyncing = false;

  function setLive(session: LiveSession | null) {
    live = session;
    setHasLive(session !== null);
  }

  function closeLive() {
    live?.close();
    setLive(null);
  }

  /** The live connection tells only "404" for a missing note. */
  async function showLiveError(info: string) {
    if (is404(info)) await resync();
    if (!isMissing()) reportError(info);
  }

  async function resync() {
    if (resyncing) return;
    resyncing = true;
    try {
      const snap = edits.snapshot();
      const atStart = revision;
      const fresh = await api<ZeppelinNote>("zeppelin.note.get", { noteId });
      if (isDisposed() || fresh.id !== noteId || !note()) return;
      setError(null);
      if (atStart !== revision) return;
      setNote({ ...fresh, paragraphs: edits.applyRead(fresh.paragraphs, snap) });
      wasRead();
      snapshotTaken();
    } catch (e) {
      // The next sync tick retries after a different error.
      if (isGone(e)) showGone();
    } finally { resyncing = false; }
  }

  function snapshotTaken() {
    if (!needsSnapshot) return;
    needsSnapshot = false;
    edits.retryUnconfirmed();
  }

  async function connectLive() {
    if (live || liveConnecting) return;
    liveConnecting = true;
    try {
      const session = await openLiveSession(api, noteId, onLiveEvent);
      if (isDisposed()) {
        session?.close();
        return;
      }
      setLive(session);
      runs().forgetOwnRuns();
      if (session) interpreters.refreshGroups();
      else liveRetryAt = Math.max(liveRetryAt, Date.now() + LIVE_RETRY_MS);
    } finally {
      liveConnecting = false;
    }
  }

  function tellRefusedOrigin(origin: string) {
    if (toldOrigins.has(origin)) return;
    toldOrigins.add(origin);
    reportInfo(`Zeppelin closed the live connection from ${origin}. Cell output comes every ${SYNC_MS / 1000} seconds. ` +
      "For live output, ask the administrator to add this address to zeppelin.server.allowed.origins.");
  }

  function closeAndRetryLater() {
    closeLive();
    liveRetryAt = Date.now() + LIVE_RETRY_MS;
  }

  function onLiveClosed(refusedOrigin: string | undefined) {
    // A short run can finish before the first REST status check.
    revision++;
    needsSnapshot = true;
    closeAndRetryLater();
    if (refusedOrigin) {
      // The answer stays the same until an administrator changes the server.
      liveRetryAt = Infinity;
      tellRefusedOrigin(refusedOrigin);
    }
    void tick();
  }

  function takeLiveNote(server: ZeppelinNote) {
    revision++;
    runs().observeNote(server.paragraphs);
    applyServerNote(server, edits.dirtyIds());
    snapshotTaken();
    setError(null);
    selectFirst(server.paragraphs[0]?.id);
    runs().confirmRunning();
  }

  function onLiveEvent(event: LiveEvent) {
    if ((event.op === "NOTE" || event.op === "PARAGRAPH") && event.data.offsets) learnOffsets(serverKey(conn()), event.data.offsets);
    moves.observe(event);
    switch (event.op) {
      case "CLOSED":
        return onLiveClosed(event.data?.refusedOrigin);
      case "NOTE":
        if (event.data.note) takeLiveNote(event.data.note);
        return;
      case "NOTE_MISSING":
        // The list depends on the permissions of the user, so the read of the note decides.
        return void resync();
      case "NOTE_RUNNING_STATUS":
        revision++;
        runs().observeServerStatus(event.data.status);
        return runs().notifyWhenRunEnds();
      case "PROGRESS":
        return runs().setProgress({ id: event.data.id, percent: event.data.progress });
      case "ERROR_INFO":
        if (event.data.info) void showLiveError(event.data.info);
        return;
      case "AUTH_INFO":
      case "SESSION_LOGOUT":
        if (event.data.info) reportError(event.data.info);
        return closeAndRetryLater();
      case "SAVE_NOTE_FORMS": {
        const { params, forms } = event.data.formsData;
        if (note()) noteForms().takeChange({ noteParams: params, noteForms: forms });
        return;
      }
      default:
        return onCellEvent(event);
    }
  }

  function withLocalEdits(event: CellEvent): CellEvent {
    if (event.op === "PARAGRAPH") return { ...event, data: { paragraph: edits.receiveLive(event.data.paragraph) } };
    if (event.op !== "PARAGRAPH_ADDED") return event;
    const [paragraph] = edits.recoverAdded([event.data.paragraph]);
    return { ...event, data: { ...event.data, paragraph } };
  }

  function onCellEvent(received: CellEvent) {
    const n = note();
    if (!n) return;
    revision++;
    const event = withLocalEdits(received);
    if (event.op === "PARAGRAPH") runs().observeCell(event.data.paragraph);
    if (event.op === "PARAGRAPH_REMOVED") runs().observeRemoval(event.data.id);
    if (event.op === "PARAGRAPH_MOVED" && moves.isMoving()) return;
    const dirty = edits.dirtyIds();
    setNote({ ...n, paragraphs: applyLiveEvent(n.paragraphs, event, (id) => dirty.has(id)) });
    runs().notifyWhenRunEnds();
  }

  function applyServerNote(server: ZeppelinNote, keep: ReadonlySet<string>) {
    const received = moves.inLocalOrder(server.paragraphs).map(edits.receiveLive);
    setNote({ ...server, paragraphs: reconcileNote(cells(), edits.recoverAdded(received), keep) });
    wasRead();
  }

  async function tick() {
    // The live connection brings the same data without a request.
    if (isDisposed() || live || syncInFlight) return;
    // A run that can end with a notification is polled also when the user looks at something else.
    if (!runs().awaitsNotification()) {
      if (!isVisible()) return;
      try {
        if (!(await getCurrentWindow().isFocused())) return;
      } catch { /* browser: treat as focused */ }
    }
    if (isDisposed() || live || syncInFlight) return;
    if (Date.now() >= liveRetryAt) void connectLive();
    syncInFlight = true;
    try {
      if (needsSnapshot) await resync();
      if (isDisposed() || live) return;
      const atStart = revision;
      const jobs = await api<ZeppelinNoteJobs>("zeppelin.note.jobs", { noteId });
      if (!isDisposed() && atStart === revision && !live) runs().applyJobs(jobs);
    } catch { /* next tick retries */ }
    finally { syncInFlight = false; }
  }

  return {
    session: () => live,
    hasLive,
    revision: () => revision,
    dropOlderReads: () => { revision++; },
    /** The next tick reads the note again. With a live connection, the events bring the changes. */
    dropRead() {
      needsSnapshot = true;
      if (live) edits.verifyReviews();
    },
    resync,
    tick,
    start() {
      timer = setInterval(() => void tick(), SYNC_MS);
      void connectLive();
    },
    stop() {
      clearInterval(timer);
      closeLive();
    },
  };
}
