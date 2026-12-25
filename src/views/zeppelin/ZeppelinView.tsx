import { batch as inOneUpdate, createEffect, createMemo, createSignal, createUniqueId, For, lazy, on, onCleanup, onMount, Show, untrack } from "solid-js";
import FastForward from "lucide-solid/icons/fast-forward";
import Square from "lucide-solid/icons/square";
import Paintbrush from "lucide-solid/icons/paintbrush";
import Play from "lucide-solid/icons/play";
import Check from "lucide-solid/icons/check";
import X from "lucide-solid/icons/x";
import Clock from "lucide-solid/icons/clock";
import LoaderCircle from "lucide-solid/icons/loader-circle";
import ChevronDown from "lucide-solid/icons/chevron-down";
import ChevronRight from "lucide-solid/icons/chevron-right";
import ArrowLeft from "lucide-solid/icons/arrow-left";
import ArrowRight from "lucide-solid/icons/arrow-right";
import Ellipsis from "lucide-solid/icons/ellipsis";
import SettingsIcon from "lucide-solid/icons/settings";
import WrapText from "lucide-solid/icons/text-wrap";
import Search from "lucide-solid/icons/search";
import NotebookNavigator, { registerSymbols, type Mode } from "./NotebookNavigator";
import { openLink } from "../../links";
import { sendNotification } from "@tauri-apps/plugin-notification";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { callSidecar } from "../../sidecar";
import { connExtras } from "../../connections/params";
import { cachedQuery, queryClient } from "../spark/query";
import type { Connection } from "../../connections/types";
import type {
  ZeppelinInterpreterSetting, ZeppelinNote, ZeppelinNoteJobs, ZeppelinParagraph, ZeppelinParagraphConfig,
} from "../../zeppelin/types";
import { columnWidth, FULL_WIDTH_COLUMNS, hasCode, isCollapsed, isExecuting, isTerminal, joinParagraphText, noteStatus, parseZeppelinDate, reconcileNote, sameRevs, splitParagraph, takeServerText, withOutputHeight, type ParagraphRevState } from "../../zeppelin/helpers";
import { notebookIntelligence } from "../../zeppelin/intelligence";
import { learnFromJobs, learnOffsets, serverKey } from "../../zeppelin/serverClock";
import { withSavedChart } from "../../zeppelin/savedChart";
import { announceChange } from "../../zeppelin/noteCommands";
import { noteLink, sharedNoteLink } from "../../zeppelin/noteList";
import { content, notebookDrafts, same, type Content } from "../../zeppelin/drafts";
import { invalidateIndex } from "../../zeppelin/indexEvents";
import { nextRunStart, readRunHistory, recordRuns, watchRun, type RunRecord, type RunStart } from "../../zeppelin/execution";
import { isComposingKey } from "../../composition";
import CodeEditor, { type EditorHandle } from "../../components/CodeEditor";
import { formEdits, noteFormCell, notePasswordNames, passwordNames, sameValue, serverValue, visibleForms, type FormValues } from "../../zeppelin/forms";
import { createSaveQueue } from "../../zeppelin/saveQueue";
import { restartInterpreter } from "../../zeppelin/restart";
import { trackSave } from "../../zeppelin/runningSaves";
import { applyLiveEvent, openLiveSession, type LiveEvent, type LiveSession } from "../../zeppelin/live";
import {
  changesWithDefault, codeStart, fullInterpreterName, groupsFromSettings, hasInterpreter, interpreterChange, interpreterResolver,
  noteDefaultName, resolveInterpreter, usesNoteDefault, withInterpreter,
  type InterpreterGroup,
} from "../../zeppelin/interpreters";
import TextDiff from "../../components/TextDiff";
import PopupMenu, { type MenuItem } from "../../components/PopupMenu";
import { copyOrReport } from "../../clipboard";
import { openContextMenu } from "../../contextmenu";
import ResultView from "./ResultView";
import CellForms from "./CellForms";
import CellGrip, { type CellLayout } from "./CellGrip";
import ResizeHandle from "./ResizeHandle";
import { CellProgress, glyph, isDisabled, RunInfo, StateIcon } from "./CellStatus";
import { registerBreadcrumb, registerHeaderActions, registerTabStatus, unregisterHeaderChrome } from "../../breadcrumb";
import { onFindRequest } from "../../find";
import { onRefreshRequest } from "../../refresh";
import { counted, formatDuration } from "../../format";
import { reportError, reportInfo, reportSuccess, trackTask } from "../../status";
import { shouldNotify } from "../../notify";
import { activateTab, onAppSelection, setSetting, setTabTitle, setting } from "../../store";
import { confirmDialog } from "../../dialogs";
import { errorText } from "../../errorText";

const PERCENT_MAX = 100;
const RUN_TICK_MS = 1000;
const JOIN_REFUSED = "Cannot join cells that use different interpreters.";
const DISABLED_CELL = "This cell is disabled. Enable it in the menu of the cell.";
const WAIT_FOR_RUN = "Wait for the current run to finish before you change the default interpreter.";
const WAIT_FOR_DEFAULT = "Wait for the current change of the default interpreter to finish.";
const DRAFT_SAVED = "The draft is already saved on the server. The app did not discard it.";
const LIVE_CLOSED = "The live connection to Zeppelin is closed. Try again later.";
const NOTE_FORMS_NEED_LIVE = "The app needs the live connection to change these values.";
const CELL_CHANGED_DURING_SAVE = "The cell changed during save. Check the code and run it again.";
const NOTE_CHANGED_DURING_SAVE = "The notebook changed during save. Check the cells before running again.";
const QUEUE_CELL_CHANGED = "Queue stopped. A cell changed or could not be saved.";
const LIVE_GROUPS_TIMEOUT_MS = 3000;
const OTHER_RUNS_READ_MS = 3000;
const DIRECTIVE_LINE = /^%[\w.-]+(?:\(.*\))?$/;
const INDEX_CHANGES = /^zeppelin\.paragraph\.(add|update|move|delete)$/;
const NOTE_CHANGES = /^zeppelin\.(paragraph\.(add|update|move|delete|config)|live\.(defaultInterpreter|noteParams))$/;
const INITIAL_CELLS = 12;
const LAYOUT_SETTLE_MS = 1500;
const NOTE_GONE = "This note is not on the server now.";
const LAST_COPY_NOTE = " The cells show the last copy, and the app keeps your unsaved text.";
const QUEUE_ENDS: Record<string, string> = {
  ERROR: "The cell failed.",
  ABORT: "The run of the cell was stopped.",
  UNKNOWN: "The server did not tell how the run ended.",
};
type HiddenPart = "code" | "result";
const HIDE_SETTINGS = { code: "editorHide", result: "tableHide" } as const;
const SILENT_FAILURE_MS = 1000;
const HISTORY_LIMIT = 50;
const COPY_LIMIT = 10;

interface CellCopy { title: string; text: string; config?: ZeppelinParagraphConfig }
const REPLACED_LIMIT = 5;
const MAX_COPY_LENGTH = 32768;
const RECYCLE_THRESHOLD = 100;
const PREFETCH_MARGIN = "1200px 0px";
// In a view that is not wider than this, each cell has the full width.
const NARROW_VIEW_PX = 700;
const WIDTH_CHOICES = [["Full", 12], ["3/4", 9], ["2/3", 8], ["1/2", 6], ["1/3", 4], ["1/4", 3]] as const;
// Each notebook tab gets the same refusal. One message for each address is enough.
const toldOrigins = new Set<string>();
const CellHistory = lazy(() => import("./CellHistory"));
const ZeppelinSettingsDialog = lazy(() => import("./ZeppelinSettingsDialog"));
const SparkActivity = lazy(() => import("./SparkActivity"));
const DataExplorer = lazy(() => import("./DataExplorer"));
const TemplatePanel = lazy(() => import("./TemplatePanel"));
const RunHistory = lazy(() => import("./RunHistory"));

interface ConfigChange {
  pid: string;
  apply: (config: ZeppelinParagraphConfig) => ZeppelinParagraphConfig;
  /** The view of the user stays also when the user cannot change the note, so a failure needs no message. */
  isOptional?: boolean;
}

interface ChangedValue {
  name: string;
  before: unknown;
  saved: unknown;
}

interface SavedValue {
  /** All the values that the app replaced during the run. */
  replaced: unknown[];
  saved: unknown;
}

interface InterpreterMenu {
  x: number;
  y: number;
  items: MenuItem[];
}

type DefaultGroup = ZeppelinNote["defaultInterpreterGroup"];

interface Props {
  conn: Connection;
  noteId: string;
  tabKey: string;
  active?: boolean;
}

export default function ZeppelinView(props: Props) {
  const [note, setNote] = createSignal<ZeppelinNote | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [selected, setSelected] = createSignal<string | null>(null);
  // The choices in this tab. Without a choice, the settings of the note apply.
  const [hidden, setHidden] = createSignal<Record<string, Partial<Record<HiddenPart, boolean>>>>({});
  const [gapIndex, setGapIndex] = createSignal<number | null>(null);
  const [moreAt, setMoreAt] = createSignal<{ x: number; y: number } | null>(null);
  const [paraMenu, setParaMenu] = createSignal<{ x: number; y: number; pid: string } | null>(null);
  const [interpreterMenu, setInterpreterMenu] = createSignal<InterpreterMenu | null>(null);
  const [groups, setGroups] = createSignal<InterpreterGroup[] | null>(null, {
    // Each menu loads the groups again. The same groups must not start the analysis of all cells again.
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  });
  let groupsRequest: Promise<void> | undefined;
  let groupsRequests = 0;
  let groupsApplied = 0;
  const [menuLoading, setMenuLoading] = createSignal<string>();
  const defaultGroup = createMemo(() => note()?.defaultInterpreterGroup);
  const resolver = createMemo(() => interpreterResolver(defaultGroup(), groups()));
  let defaultReads = 0;
  let defaultApplied = 0;
  let defaultRead: { request: number; answer: Promise<DefaultGroup> } | undefined;
  // The open checks of runs. A run that ends during its check can have used a default that the app does not know yet.
  const [openRunChecks, setOpenRunChecks] = createSignal<ReadonlySet<number>>(new Set());
  let runChecks = 0;
  // The read that waits. It replaces the reads for all the runs that start during the wait.
  let otherRunsWait: { timer?: ReturnType<typeof setTimeout> } | undefined;
  let otherRunsReadAt = -Infinity;
  let defaultChange: Promise<boolean> | undefined;
  // The cells of Run all that did not finish yet, as they were before the run.
  const [runAllCells, setRunAllCells] = createSignal<ReadonlyMap<string, ZeppelinParagraph>>(new Map());
  const [settingsOpen, setSettingsOpen] = createSignal(false);
  const [activity, setActivity] = createSignal(false);
  const [explorer, setExplorer] = createSignal(false);
  const [templates, setTemplates] = createSignal(false);
  const [clips, setClips] = createSignal<string[]>([]);
  function rememberCopy(text: string) {
    if (text.length > MAX_COPY_LENGTH) return;
    setClips(previous => [text, ...previous.filter(item => item !== text)].slice(0, COPY_LIMIT));
  }
  const [historyOpen, setHistoryOpen] = createSignal(false);
  const [inspecting, setInspecting] = createSignal(false);
  const [wrap, setWrap] = createSignal(setting("zeppelin.wrap", false));
  let scrollEl: HTMLDivElement | undefined;
  const blockEls = new Map<string, HTMLDivElement>();
  const mountCells = new Map<string, () => void>();
  const recycle = new WeakMap<Element, (height: number) => void>();
  const observer = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.target.isConnected) continue;
      if (entry.isIntersecting) mountCells.get((entry.target as HTMLElement).dataset.cell!)?.();
      else if (entry.boundingClientRect.height) recycle.get(entry.target)?.(entry.boundingClientRect.height);
    }
  }, { rootMargin: PREFETCH_MARGIN });
  // A container query needs layout containment in older WebKit. Then the completion list of an editor is cut off.
  const [narrow, setNarrow] = createSignal(false);
  const widthObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(([entry]) => {
    const { width } = entry.contentRect;
    // A hidden tab has no width.
    if (width) setNarrow(width <= NARROW_VIEW_PX);
  });
  let syncTimer: ReturnType<typeof setInterval> | undefined;
  let syncInFlight = false;
  let needsSnapshot = false;
  let resyncing = false;
  let awaitedRun: { started: number; ids: string[] } | undefined;
  const [serverRunning, setServerRunning] = createSignal(false);
  let runningRequests = 0;
  let runningApplied = 0;
  let runningRetry: ReturnType<typeof setTimeout> | undefined;
  const [runProgress, setRunProgress] = createSignal<{ id: string; percent: number } | null>(null);
  const [now, setNow] = createSignal(Date.now());
  // A note from the cache can have an old state, so a difference from it does not show when a run started.
  const [readFromServer, setReadFromServer] = createSignal(false);
  let fetched = false;
  const removed404 = new Set<string>();
  const pendingSaves = new Set<string>();
  const submitting = new Set<string>();
  const cellPosts = new Map<string, Promise<unknown>>();
  // The cells that this app started and that did not end yet. Run all has its own list.
  const ownRuns = new Set<string>();
  const forms = formEdits();
  // The contents that the last saves of a cell replaced. A late live event can still bring them.
  const replacedCopies = new Map<string, Content[]>();
  const verifying = new Set<string>();
  const cancelling = new Set<string>();
  const discards = new Map<string, { missedRetry: boolean }>();
  let stoppingAll = false;
  let submittingAll = false;
  let stopRevision = 0;
  const [marked, setMarked] = createSignal(new Set<string>());
  const selectionKey = `zeppelin.selection:${props.tabKey}`;
  const [savedSelection, setSavedSelection] = createSignal<string[]>([]);
  try {
    const saved = JSON.parse(localStorage.getItem(selectionKey) ?? "[]");
    if (Array.isArray(saved) && saved.every(id => typeof id === "string")) setSavedSelection(saved);
  } catch { reportInfo("Could not restore the saved cell selection."); }
  function saveSelection(ids: string[]) {
    try {
      if (ids.length) localStorage.setItem(selectionKey, JSON.stringify(ids));
      else localStorage.removeItem(selectionKey);
      setSavedSelection(ids);
    } catch { reportInfo("Could not save the cell selection."); }
  }
  const queueKey = `zeppelin.queue:${props.tabKey}`;
  const [interrupted, setInterrupted] = createSignal<string>();
  try { setInterrupted(localStorage.getItem(queueKey) ?? undefined); }
  catch { /* Draft storage reports unavailable local storage. */ }
  function checkpoint(id?: string) {
    try {
      if (id) localStorage.setItem(queueKey, id);
      else localStorage.removeItem(queueKey);
    } catch { reportInfo("Could not save the queue status on this device."); }
    setInterrupted(undefined);
  }
  const [copies, setCopies] = createSignal<CellCopy[]>([]);
  const [dropIndex, setDropIndex] = createSignal<number>();
  let inserting = false;
  const [batch, setBatch] = createSignal<{ index: number; total: number; id: string; planned: ReadonlySet<string> }>();
  let watcher: ReturnType<typeof watchRun> | undefined;
  let submission: Promise<unknown> | undefined;
  let stopping = false;
  const localRevs = new Map<string, number>();
  const savedRevs = new Map<string, number>();
  const rev = (pid: string) => localRevs.get(pid) ?? 0;
  const savedRev = (pid: string) => savedRevs.get(pid) ?? 0;
  const revs = (pid: string): ParagraphRevState => ({ localRev: rev(pid), savedRev: savedRev(pid) });
  // An id that is not in the snapshot had no edit when the read started.
  const NO_REVS: ParagraphRevState = { localRev: 0, savedRev: 0 };
  const snapshotRevs = () => new Map([...localRevs.keys()].map(pid => [pid, revs(pid)]));
  const bumpRev = (pid: string) => localRevs.set(pid, rev(pid) + 1);
  const SYNC_MS = 3000;
  const LIVE_RETRY_MS = 30000;
  let live: LiveSession | null = null;
  // Undefined until the first attempt to connect ends.
  const [hasLive, setHasLive] = createSignal<boolean>();
  function setLive(session: LiveSession | null) {
    live = session;
    setHasLive(session !== null);
  }
  let liveRevision = 0;
  let liveConnecting = false;
  let liveRetryAt = 0;
  let disposed = false;
  const titleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const TITLE_DEBOUNCE_MS = 800;
  const saveQueues = new Map<string, () => Promise<void>>();
  const handles = new Map<string, EditorHandle>();
  const drafts = notebookDrafts(props.conn.id, props.noteId, reportError, (pid, copy) => {
    savedRevs.set(pid, rev(pid));
    patchParagraph({ id: pid, ...copy });
  });
  const historyKey = `zeppelin.history:${props.tabKey}`;
  const [historyCell, setHistoryCell] = createSignal<string>();
  const [navigator, setNavigator] = createSignal<Mode>();
  const [symbol, setSymbol] = createSignal("");
  type Location = { id: string; cursor: number };
  const [back, setBack] = createSignal<Location[]>([]);
  const [forward, setForward] = createSignal<Location[]>([]);

  function location() {
    const id = selected();
    return id ? { id, cursor: handles.get(id)?.cursor() ?? 0 } : undefined;
  }

  function travel(previous: boolean) {
    const stack = previous ? back() : forward();
    const index = stack.findLastIndex(item => byId().has(item.id));
    (previous ? setBack : setForward)(stack.slice(0, Math.max(index, 0)));
    if (index < 0) return;
    const current = location();
    if (current) (previous ? setForward : setBack)(items => [...items, current].slice(-HISTORY_LIMIT));
    const { id, cursor } = stack[index];
    reveal(id, false);
    const editor = handles.get(id);
    if (!editor) return;
    const text = editor.text();
    const pos = Math.min(cursor, text.length);
    void editor.select(pos, pos, text);
  }
  const [recent, setRecent] = createSignal<string[]>([]);
  const [revision, setRevision] = createSignal(0);
  function refreshNavigator() {
    setRevision(n => n + 1);
  }
  function reveal(id: string, record = true) {
    const p = paragraphs().find(cell => cell.id === id);
    if (!p) return;
    const current = location();
    if (record && current) {
      setBack(items => [...items, current].slice(-HISTORY_LIMIT));
      setForward([]);
    }
    if (isCollapsed(p.config ?? undefined)) setCollapsed(p, false);
    showCode(id);
    selectParagraph(id);
  }
  const intelligence = notebookIntelligence(props.tabKey, note, () => live, editText, async (id) => {
    reveal(id);
    await handles.get(id)?.focus("start");
  }, resolver, () => openRunChecks().size > 0 || !readFromServer() ? undefined : defaultGroup());
  let pendingFocus: string | null = null;

  function editTitle(pid: string, title: string) {
    const cell = byId().get(pid);
    if (cell) drafts.edit(cell, { title });
    bumpRev(pid);
    patchParagraph({ id: pid, title });
    clearTimeout(titleTimers.get(pid));
    titleTimers.set(pid, setTimeout(() => void flushTitle(pid), TITLE_DEBOUNCE_MS));
  }

  function flushTitle(pid: string): Promise<void> {
    if (!titleTimers.has(pid)) return Promise.resolve();
    clearTimeout(titleTimers.get(pid));
    titleTimers.delete(pid);
    return saveParagraph(pid);
  }

  function editText(pid: string, text: string): Promise<void> {
    const cell = byId().get(pid);
    if (cell) drafts.edit(cell, { text });
    bumpRev(pid);
    patchParagraph({ id: pid, text });
    return saveParagraph(pid);
  }

  const connectionId = props.conn.id;

  // The title and the text go out in one request. A queue for each paragraph keeps the requests in order.
  function saveParagraph(pid: string): Promise<void> {
    let request = saveQueues.get(pid);
    if (!request) {
      request = createSaveQueue(() => sendParagraph(pid));
      saveQueues.set(pid, request);
    }
    return trackSave(connectionId, request());
  }

  async function sendParagraph(pid: string) {
    const p = paragraphs().find((x) => x.id === pid);
    if (!p || drafts.reviews().has(pid) || rev(pid) === savedRev(pid)) return;
    const sentRev = rev(pid);
    const pending = drafts.sending(p);
    if (!pending) {
      savedRevs.set(pid, sentRev);
      return;
    }
    const { expected, local } = pending;
    if (local.text !== (p.text ?? "")) {
      const editor = handles.get(pid);
      if (editor?.text() === local.text) editor.replace(local.text);
      patchParagraph({ id: pid, text: local.text });
    }
    pendingSaves.add(pid);
    let failure: string | undefined;
    try {
      const result = await api<{ saved?: boolean; conflict?: ZeppelinParagraph } | null>("zeppelin.paragraph.update", {
        noteId: props.noteId, paragraphId: pid, ...local, expected,
      });
      if (result?.saved === false) {
        if (result.conflict?.id !== pid) throw new Error("Cannot verify the server copy.");
        drafts.observe(result.conflict);
        return;
      }
      savedRevs.set(pid, sentRev);
      if (!same(expected, local)) rememberReplaced(pid, expected, local);
      if (setting(historyKey, false)) {
        const version = { ...expected, replacedAt: Date.now() };
        void import("../../zeppelin/history").then(h => h.archiveRevision(props.tabKey, pid, version)).catch(reportError);
      }
    } catch (e) {
      failure = errorText(e);
      if (handleParagraphError(pid, e)) return;
      reportError(e);
    } finally {
      pendingSaves.delete(pid);
      drafts.settled(pid, savedRev(pid) === sentRev, failure);
    }
  }

  function rememberReplaced(pid: string, replaced: Content, saved: Content) {
    const older = (replacedCopies.get(pid) ?? []).filter(copy => !same(copy, saved));
    replacedCopies.set(pid, [...older, replaced].slice(-REPLACED_LIMIT));
  }

  async function flushParagraph(pid: string) {
    if (drafts.reviews().has(pid)) return false;
    const before = rev(pid);
    clearTimeout(titleTimers.get(pid));
    titleTimers.delete(pid);
    await handles.get(pid)?.flush();
    if (before === rev(pid) && rev(pid) !== savedRev(pid)) await saveParagraph(pid);
    return !drafts.reviews().has(pid) && rev(pid) === savedRev(pid) && paragraphs().some(p => p.id === pid);
  }

  async function prepareMerge(pid: string, showDifference: () => void) {
    const review = drafts.reviews().get(pid);
    if (!review?.base || pendingSaves.has(pid)) return;
    const { mergeLines } = await import("../../zeppelin/merge");
    if (disposed || drafts.reviews().get(pid) !== review || !byId().has(pid)) return;
    const { base, local, remote } = review;
    const text = mergeLines(base.text, local.text, remote.text);
    const title = mergeLines(base.title, local.title, remote.title);
    if (text === undefined || title === undefined) {
      showDifference();
      return reportInfo("Both copies changed the same lines. Choose one copy.");
    }
    const merged = { text, title };
    if (text === local.text && title === local.title) return reportInfo("The local draft already contains these changes.");
    if (!await confirmDialog({ title: "Use this combined draft?", confirmLabel: "Use draft",
      edits: [{ label: "Title", before: local.title, after: title }, { label: "Code", before: local.text, after: text }],
    })) return;
    const cell = byId().get(pid);
    if (disposed || !cell || drafts.reviews().get(pid) !== review || pendingSaves.has(pid)) return;
    clearTimeout(titleTimers.get(pid));
    titleTimers.delete(pid);
    bumpRev(pid);
    handles.get(pid)?.replace(text);
    drafts.edit(cell, merged);
    drafts.flush();
    patchParagraph({ id: pid, ...merged });
  }

  async function resolveDraft(pid: string, local: boolean) {
    const review = drafts.reviews().get(pid);
    if (!review || !byId().has(pid)) return;
    if (pendingSaves.has(pid)) return reportInfo("Wait for the current save to finish.");
    if (local) {
      const text = handles.get(pid)?.text();
      const revision = rev(pid);
      pendingSaves.add(pid);
      try {
        const fresh = await api<ZeppelinParagraph>("zeppelin.paragraph.get", { noteId: props.noteId, paragraphId: pid });
        if (disposed || drafts.reviews().get(pid) !== review || !byId().has(pid)) return;
        if (fresh?.id !== pid) return reportInfo("Cannot verify this cell. The draft was not sent.");
        if ((fresh.text ?? "") !== review.remote.text || (fresh.title ?? "") !== review.remote.title) {
          drafts.observe(fresh);
          if (!drafts.has(pid)) return;
          return reportInfo("The server copy changed. Compare it again before saving.");
        }
        if (rev(pid) !== revision || handles.get(pid)?.text() !== text) return reportInfo("The draft changed. Check it before saving.");
      } catch (error) {
        return reportError(error);
      } finally {
        pendingSaves.delete(pid);
      }
    }
    if (!local) return replaceDraft(pid, review.remote);
    const choice = drafts.acceptLocal(pid);
    if (!choice) return;
    showCopy(pid, choice);
    void saveParagraph(pid);
  }

  function showCopy(pid: string, copy: Content) {
    clearTimeout(titleTimers.get(pid));
    titleTimers.delete(pid);
    bumpRev(pid);
    handles.get(pid)?.replace(copy.text);
    patchParagraph({ id: pid, ...copy });
  }

  function replaceDraft(pid: string, remote: Content) {
    showCopy(pid, remote);
    savedRevs.set(pid, rev(pid));
    drafts.discard(pid);
  }

  function canDiscardUnconfirmed(pid: string): boolean {
    if (disposed || !byId().has(pid) || drafts.reviews().has(pid)) return false;
    const isPending = pendingSaves.has(pid);
    if (!isPending && drafts.unconfirmed().has(pid)) return true;
    reportInfo(isPending ? "Wait for the current save to finish." : DRAFT_SAVED);
    return false;
  }

  function editorCopy(pid: string): Content {
    const cell = byId().get(pid);
    return { title: cell?.title ?? "", text: handles.get(pid)?.text() ?? cell?.text ?? "" };
  }

  async function discardUnconfirmed(pid: string) {
    if (discards.has(pid) || !canDiscardUnconfirmed(pid)) return;
    const discard = { missedRetry: false };
    discards.set(pid, discard);
    try {
      await confirmDiscardUnconfirmed(pid);
    } finally {
      discards.delete(pid);
      if (discard.missedRetry) retryUnconfirmed(pid);
    }
  }

  async function confirmDiscardUnconfirmed(pid: string) {
    const title = `Discard the local draft of cell ${ids().indexOf(pid) + 1}?`;
    if (!await confirmDialog({ title, confirmLabel: "Discard", danger: true }) || !canDiscardUnconfirmed(pid)) return;
    const discarded = editorCopy(pid);
    try {
      const fresh = await api<ZeppelinParagraph>("zeppelin.paragraph.get", { noteId: props.noteId, paragraphId: pid });
      if (!canDiscardUnconfirmed(pid)) return;
      if (fresh?.id !== pid) return reportInfo("Cannot verify this cell. The draft was not discarded.");
      if (!same(editorCopy(pid), discarded)) return reportInfo("The draft changed. Check it before you discard it.");
      replaceDraft(pid, content(fresh));
    } catch (error) {
      if (disposed || handleParagraphError(pid, error)) return;
      reportError(error);
    }
  }

  function registerEditor(pid: string, handle: EditorHandle | null) {
    if (!handle) {
      handles.delete(pid);
      return;
    }
    handles.set(pid, handle);
    if (pendingFocus !== pid) return;
    pendingFocus = null;
    void handle.focus("end");
  }

  function api<T>(method: string, extra: Record<string, unknown> = {}): Promise<T> {
    const connection = props.conn.id;
    const result = callSidecar<T>(method, {
      url: props.conn.url,
      ...connExtras(props.conn),
      ...extra,
    }, connection);
    if (NOTE_CHANGES.test(method)) trackNoteChange(result);
    if (!INDEX_CHANGES.test(method)) return result;
    return result.then(value => {
      invalidateIndex(connection);
      return value;
    });
  }

  const noteKey = [props.conn.id, "zeppelin.note.get", { noteId: props.noteId }];
  let noteChanged = false;

  function trackNoteChange(request: Promise<unknown>) {
    noteChanged = true;
    const ended = () => { if (disposed) dropCachedNote(); };
    void request.then(ended, ended);
  }

  /** Stops the running reads too, because their answers can be old. Another open view reads the note again. */
  function dropCachedNote() {
    queryClient.removeQueries({ queryKey: noteKey, type: "inactive" });
    void queryClient.resetQueries({ queryKey: noteKey });
  }

  // Solid runs cleanups in reverse order. This one must run after the cleanup of noteQuery, which is still active before that.
  onCleanup(() => { if (noteChanged) dropCachedNote(); });

  function recoverAdded(server: ZeppelinParagraph[]) {
    return server.map(p => byId().has(p.id) ? p : drafts.recover(p));
  }

  function applyFetchedNote(server: ZeppelinParagraph[], snap: Map<string, ParagraphRevState>): ZeppelinParagraph[] {
    for (const p of server) if (sameRevs(revs(p.id), snap.get(p.id) ?? NO_REVS)) drafts.observe(p);
    const local = paragraphs();
    const keep = new Set(
      local.filter((p) => drafts.has(p.id) || !takeServerText(revs(p.id), snap.get(p.id) ?? NO_REVS)).map((p) => p.id),
    );
    return reconcileNote(local, recoverAdded(server), keep);
  }

  const noteQuery = cachedQuery<{ d: ZeppelinNote; snap: Map<string, ParagraphRevState>; revision: number }>(
    () => noteKey,
    async () => {
      const snap = snapshotRevs();
      const revision = liveRevision;
      const d = await api<ZeppelinNote>("zeppelin.note.get", { noteId: props.noteId });
      fetched = true;
      return { d, snap, revision };
    },
    0,
  );

  createEffect(() => {
    const res = noteQuery.data();
    if (!res) return;
    const d = res.d;
    if (!d || d.id !== props.noteId || !Array.isArray(d.paragraphs)) {
      setError("The server did not return the requested notebook.");
      return;
    }
    setError(null);
    const n = untrack(note);
    if (n && res.revision !== liveRevision) {
      // The next sync tick reads the note again. With a live connection, the events bring the changes.
      needsSnapshot = true;
      if (live) untrack(verifyReviews);
      return;
    }
    const next = untrack(() => n ? applyFetchedNote(d.paragraphs, res.snap) : d.paragraphs.map(drafts.recover));
    setNote({ ...d, paragraphs: next });
    if (fetched) setReadFromServer(true);
    if (untrack(selected) === null && d.paragraphs.length > 0) setSelected(d.paragraphs[0].id);
  });
  createEffect(() => {
    if (!noteQuery.error()) return;
    if (isNoteGone(noteQuery.reason())) showNoteGone();
    else setError(noteQuery.error());
  });

  function load() {
    void queryClient.invalidateQueries({ queryKey: noteKey });
  }

  onMount(load);

  const pathParts = () => (note()?.path ?? note()?.name ?? "").replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
  createEffect(() => {
    const title = pathParts().at(-1);
    if (title) setTabTitle(props.tabKey, title);
  });
  const notePath = createMemo(() => pathParts().join("/"));
  createEffect(on(notePath, (_, previous) => { if (previous) announceChange(props.conn); }));
  const offRefresh = onRefreshRequest(props.tabKey, () => void load());
  const [findRequests, setFindRequests] = createSignal(0);
  function openNavigator(mode: "Find" | "Symbols") {
    setSymbol("");
    setNavigator(mode);
    setFindRequests((count) => count + 1);
  }
  onCleanup(onFindRequest(props.tabKey, () => openNavigator("Find")));
  onMount(() => {
    window.addEventListener("pagehide", drafts.flush);
    window.addEventListener("central-data:flush-drafts", drafts.flush);
    document.addEventListener("visibilitychange", drafts.flush);
    syncTimer = setInterval(() => void syncTick(), SYNC_MS);
    void connectLive();
  });
  onCleanup(() => {
    disposed = true;
    clearTimeout(runningRetry);
    clearTimeout(otherRunsWait?.timer);
    observer?.disconnect();
    widthObserver?.disconnect();
    stopping = true;
    watcher?.cancel();
    window.removeEventListener("pagehide", drafts.flush);
    window.removeEventListener("central-data:flush-drafts", drafts.flush);
    document.removeEventListener("visibilitychange", drafts.flush);
    titleTimers.forEach(timer => clearTimeout(timer));
    titleTimers.clear();
    drafts.flush();
    live?.close();
    setLive(null);
    offRefresh();
    clearInterval(syncTimer);
    unregisterHeaderChrome(props.tabKey);
  });

  // These changes show at once. A server copy that arrives before their save ends must not hide them.
  const [configChanges, setConfigChanges] = createSignal<ConfigChange[]>([]);
  const configSaves = new Map<string, Promise<void>>();

  const changesByCell = createMemo(() => {
    const groups = new Map<string, ConfigChange[]>();
    for (const change of configChanges()) {
      const group = groups.get(change.pid);
      if (group) group.push(change);
      else groups.set(change.pid, [change]);
    }
    return groups;
  });
  // A new object makes the view of a cell update, so a cell with the same changes keeps its object.
  const changedCells = new WeakMap<ZeppelinParagraph, { changes: ConfigChange[]; cell: ZeppelinParagraph }>();

  function withConfigChanges(p: ZeppelinParagraph): ZeppelinParagraph {
    const changes = changesByCell().get(p.id);
    if (!changes) return p;
    const last = changedCells.get(p);
    if (last?.changes.length === changes.length && changes.every((change, i) => change === last.changes[i])) return last.cell;
    const cell = { ...p, config: changes.reduce((config, change) => change.apply(config), p.config ?? {}) };
    changedCells.set(p, { changes, cell });
    return cell;
  }

  const paragraphs = createMemo(() => {
    const cells = note()?.paragraphs ?? [];
    return changesByCell().size ? cells.map(withConfigChanges) : cells;
  });
  registerSymbols({
    get defaultInterpreter() { return note()?.defaultInterpreterGroup; },
    connection: props.conn.id,
    handles, get paragraphs() { return paragraphs(); }, get revision() { return revision(); },
    get title() { return `${props.conn.name} / ${note()?.name ?? props.noteId}`; },
    jump(hit) {
      activateTab(props.tabKey);
      queueMicrotask(async () => {
        if (disposed) return;
        reveal(hit.id);
        if (!await handles.get(hit.id)?.select(hit.from, hit.to, hit.text)) reportInfo("The cell changed. Search again.");
      });
    },
  });
  const byId = createMemo(() => new Map(paragraphs().map(p => [p.id, p])));
  const passwords = createMemo<ReadonlyMap<string, ReadonlySet<string>>>(known => new Map(paragraphs()
    .filter(p => p.settings?.forms)
    .map(p => [p.id, passwordNames(p, known.get(p.id), drafts.reviews().get(p.id)?.remote.text)])), new Map());
  const noteForms = createMemo(() => note()?.noteForms);
  const noteParams = createMemo(() => note()?.noteParams);
  const noteCode = createMemo(() => paragraphs()
    .flatMap(p => [p.text ?? "", drafts.reviews().get(p.id)?.remote.text ?? ""]).join("\n"));
  const notePasswords = createMemo<ReadonlySet<string>>(known => notePasswordNames(noteForms(), noteCode(), known), new Set());
  // During a save, an edit is compared with the sent values. Thus the user can go back to the old value.
  const [sentNoteParams, setSentNoteParams] = createSignal<FormValues>();
  let sentNoteParamsArrived = false;
  const noteFormsLabel = createUniqueId();
  const noteCell = createMemo(() =>
    noteFormCell(props.noteId, { params: sentNoteParams() ?? noteParams(), forms: noteForms() }, noteCode(), notePasswords()));
  const checkedCells = createMemo(() => marked().size ? paragraphs().filter(p => marked().has(p.id)) : []);
  const ids = createMemo(() => paragraphs().map(p => p.id), [] as string[], {
    equals: (a, b) => a.length === b.length && a.every((id, i) => id === b[i]),
  });
  createEffect(on(ids, present => replacedCopies.forEach((_, pid) => { if (!present.includes(pid)) replacedCopies.delete(pid); })));
  const selectedIndex = createMemo(() => ids().indexOf(selected() ?? ""));
  const loaded = createMemo(() => !!note());
  const [draftRevision, refreshDrafts] = createSignal(0);
  const [deleting, setDeleting] = createSignal<ReadonlySet<string>>(new Set());
  const missingDrafts = createMemo(() => {
    draftRevision();
    return loaded() ? drafts.missing(ids()).filter(draft => !deleting().has(draft.id)) : [];
  });
  const firstErrorIndex = createMemo(() => paragraphs().findIndex((p) => p.status === "ERROR"));
  const runningCount = createMemo(() => paragraphs().filter((p) => isExecuting(p.status)).length);
  // At the end of a cell, Zeppelin puts back the values of the note from the start of that cell.
  const savedDuringRun = new Map<string, SavedValue>();
  createEffect(on(runningCount, (count, previous = 0) => {
    if (count < previous) repairAfterRun();
  }));
  createEffect(() => {
    if (!sentNoteParams()) forgetReplacedValues(noteCell());
  });

  function dirtyIds(): Set<string> {
    const ids = new Set([...titleTimers.keys(), ...pendingSaves]);
    for (const p of paragraphs()) {
      if (drafts.has(p.id) || rev(p.id) !== savedRev(p.id)) ids.add(p.id);
    }
    return ids;
  }

  function is404(e: unknown): boolean {
    return /\bHTTP 404\b/i.test(String(e));
  }

  const isNoteGone = (e: unknown) => is404(e) && /No such note/i.test(String(e));

  /** No event tells the end of the runs of a deleted note. */
  function endAllRuns() {
    watcher?.cancel();
    applyServerRunning(false);
    const n = note();
    if (!n?.paragraphs.some((p) => isExecuting(p.status))) return;
    setNote({ ...n, paragraphs: n.paragraphs.map((p) => (isExecuting(p.status) ? { ...p, status: "ABORT" } : p)) });
  }

  function showNoteGone() {
    untrack(endAllRuns);
    if (untrack(error)?.startsWith(NOTE_GONE)) return;
    announceChange(props.conn);
    setError(untrack(note) ? NOTE_GONE + LAST_COPY_NOTE : NOTE_GONE);
  }

  /** The live connection tells only "404" for a missing note. */
  async function showLiveError(info: string) {
    if (is404(info)) await resyncNote();
    if (!error()?.startsWith(NOTE_GONE)) reportError(info);
  }

  function dropRemoved(pid: string) {
    const n = note();
    if (n) setNote({ ...n, paragraphs: n.paragraphs.filter((x) => x.id !== pid) });
    if (!removed404.has(pid)) {
      removed404.add(pid);
      if (!deleting().has(pid)) reportInfo("Cell was removed on the server");
    }
    void resyncNote();
  }

  function handleParagraphError(pid: string, e: unknown): boolean {
    if (isNoteGone(e)) {
      showNoteGone();
      return true;
    }
    if (is404(e)) {
      dropRemoved(pid);
      return true;
    }
    return false;
  }

  async function resyncNote() {
    if (resyncing) return;
    resyncing = true;
    try {
      const snap = snapshotRevs();
      const revision = liveRevision;
      const fresh = await api<ZeppelinNote>("zeppelin.note.get", { noteId: props.noteId });
      if (disposed || fresh.id !== props.noteId || !note()) return;
      setError(null);
      if (revision !== liveRevision) return;
      setNote({ ...fresh, paragraphs: applyFetchedNote(fresh.paragraphs, snap) });
      setReadFromServer(true);
      snapshotTaken();
    } catch (e) {
      // The next sync tick retries after a different error.
      if (isNoteGone(e)) showNoteGone();
    } finally { resyncing = false; }
  }

  /** A save that failed without a connection gets one new attempt. A save that the server refuses does not loop. */
  function snapshotTaken() {
    if (!needsSnapshot) return;
    needsSnapshot = false;
    for (const pid of drafts.unconfirmed().keys()) {
      const discard = discards.get(pid);
      if (discard) discard.missedRetry = true;
      else retryUnconfirmed(pid);
    }
  }

  function retryUnconfirmed(pid: string) {
    if (!disposed && drafts.unconfirmed().has(pid) && !pendingSaves.has(pid)) void flushParagraph(pid);
  }

  function verifyReviews() {
    for (const pid of drafts.reviews().keys()) void verifyServerText(pid);
  }

  async function verifyServerText(pid: string) {
    if (verifying.has(pid)) return;
    verifying.add(pid);
    const atStart = revs(pid);
    const replaced = replacedCopies.get(pid);
    const review = drafts.reviews().get(pid);
    try {
      const p = await api<ZeppelinParagraph>("zeppelin.paragraph.get", { noteId: props.noteId, paragraphId: pid });
      // A newer live text removes the replaced copies or changes the review.
      if (disposed || p?.id !== pid || !sameRevs(revs(pid), atStart)) return;
      if (replacedCopies.get(pid) !== replaced || drafts.reviews().get(pid) !== review) return;
      if (replaced?.some(copy => same(content(p), copy))) replacedCopies.delete(pid);
      drafts.observe(p);
      if (!drafts.has(pid) && takeServerText(revs(pid), atStart)) patchParagraph({ id: pid, title: p.title, text: p.text });
    } catch (e) {
      if (!disposed) handleParagraphError(pid, e);
    } finally {
      verifying.delete(pid);
    }
  }

  /** Zeppelin can send the text from before a save after the answer to that save. */
  function isReplacedCopy(p: ZeppelinParagraph): boolean {
    const replaced = replacedCopies.get(p.id);
    if (!replaced) return false;
    if (replaced.some(copy => same(content(p), copy))) return true;
    replacedCopies.delete(p.id);
    return false;
  }

  function receiveLiveCell(p: ZeppelinParagraph): ZeppelinParagraph {
    const local = byId().get(p.id);
    if (!local || !isReplacedCopy(p)) {
      drafts.observe(p);
      return p;
    }
    void verifyServerText(p.id);
    return { ...p, title: local.title, text: local.text };
  }

  type PolledRun = { stamp: string; loading: boolean; needsResult: boolean };
  const polled = new Map<string, PolledRun>();

  async function fetchResult(pid: string, run: PolledRun) {
    run.loading = true;
    const atStart = revs(pid);
    const revision = liveRevision;
    try {
      const p = await api<ZeppelinParagraph>("zeppelin.paragraph.get", { noteId: props.noteId, paragraphId: pid });
      if (disposed || revision !== liveRevision || polled.get(pid) !== run || p.id !== pid) return;
      run.needsResult = false;
      if (sameRevs(revs(pid), atStart)) drafts.observe(p);
      if (!drafts.has(pid) && takeServerText(revs(pid), atStart)) {
        patchParagraph(p);
      } else {
        const local = paragraphs().find((x) => x.id === pid);
        patchParagraph({ ...p, title: local?.title, text: local?.text });
      }
    } catch (e) {
      if (!disposed && revision === liveRevision && polled.get(pid) === run) handleParagraphError(pid, e);
    } finally {
      run.loading = false;
    }
  }

  function applyJobs(jobs: ZeppelinNoteJobs) {
    applyServerRunning(jobs.isRunning);
    learnFromJobs(serverKey(props.conn), jobs);
    const n = note();
    if (!n) return;
    const { progress } = noteStatus(jobs.paragraphs, jobs.isRunning);
    const localIds = n.paragraphs.map((p) => p.id);
    const serverIds = jobs.paragraphs.map((j) => j.id);
    const same = serverIds.length === localIds.length && serverIds.every((id, i) => id === localIds[i]);
    const byId = new Map(jobs.paragraphs.map((j) => [j.id, j]));
    for (const pid of polled.keys()) if (!byId.has(pid)) polled.delete(pid);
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
    setRunProgress(runningId && progress != null ? { id: runningId, percent: progress } : null);
    if (!same) {
      void resyncNote();
      return;
    }
    for (const j of jobs.paragraphs) {
      if (!j.id || !isTerminal(j.status)) {
        polled.delete(j.id);
        continue;
      }
      // A short run can start and finish between two polls with no status change.
      const stamp = `${j.status}:${j.started ?? ""}:${j.finished ?? ""}`;
      let run = polled.get(j.id);
      const previous = before.get(j.id);
      const changed = j.status !== previous?.status;
      if (!run || run.stamp !== stamp || changed) {
        const last = previous?.dateFinished;
        const newer = !!last && !!j.finished &&
          (parseZeppelinDate(j.finished) ?? Date.parse(j.finished)) > (parseZeppelinDate(last) ?? Date.parse(last));
        run = { stamp, loading: false, needsResult: changed || !!run || newer };
        polled.set(j.id, run);
      }
      if (run.needsResult && !run.loading) void fetchResult(j.id, run);
    }
    notifyWhenRunEnds();
  }

  function notifyWhenRunEnds() {
    if (!awaitedRun || running()) return;
    setRunAllCells(new Map());
    const { started, ids } = awaitedRun;
    awaitedRun = undefined;
    if (!ids.some(id => byId().has(id))) return;
    void notifyRun(noteTitle(), endStatus(ids), Date.now() - started);
  }

  function endStatus(ids: string[]) {
    const statuses = ids.map(id => byId().get(id)?.status);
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
      const jobs = await api<ZeppelinNoteJobs>("zeppelin.note.jobs", { noteId: props.noteId });
      if (disposed) return;
      applyServerRunning(jobs.isRunning, request);
      notifyWhenRunEnds();
    } catch {
      // A note without a run can send no more events, so the check must start again here.
      if (!disposed && live && (serverRunning() || awaitedRun)) runningRetry = setTimeout(() => void checkServerRunning(), SYNC_MS);
    }
  }

  async function connectLive() {
    if (live || liveConnecting) return;
    liveConnecting = true;
    try {
      const session = await openLiveSession(api, props.noteId, onLiveEvent);
      if (disposed) {
        session?.close();
        return;
      }
      setLive(session);
      // A run can end while there is no live connection.
      ownRuns.clear();
      if (session) groupsRequest = loadGroups(() => session.interpreters());
      else liveRetryAt = Math.max(liveRetryAt, Date.now() + LIVE_RETRY_MS);
    } finally {
      liveConnecting = false;
    }
  }

  async function readGroups(read: () => Promise<InterpreterGroup[]>) {
    const request = ++groupsRequests;
    const answer = await read();
    if (disposed || request < groupsApplied) return;
    groupsApplied = request;
    setGroups(answer);
  }

  async function loadGroups(read: () => Promise<InterpreterGroup[]>) {
    try {
      await readGroups(read);
    } catch (e) {
      if (!disposed) console.warn("Zeppelin did not give its interpreters", e);
    }
  }

  const restGroups = async () => groupsFromSettings(await api<ZeppelinInterpreterSetting[]>("zeppelin.interpreters"));

  function refreshGroups() {
    const session = live;
    groupsRequest = loadGroups(session ? () => session.interpreters() : restGroups);
  }

  async function knownGroups(): Promise<InterpreterGroup[]> {
    const known = groups();
    if (known) {
      refreshGroups();
      return known;
    }
    const slow = new Promise<void>(resolve => { setTimeout(resolve, LIVE_GROUPS_TIMEOUT_MS); });
    await Promise.race([groupsRequest, slow]);
    if (!groups()) await readGroups(restGroups).catch(async (e) => {
      // Only an administrator can use REST for this. The slow live answer can still arrive.
      await groupsRequest;
      if (!groups()) throw e;
    });
    return groups() ?? [];
  }

  function applyDefaultGroup(group: string | null | undefined) {
    if (group === defaultGroup()) return;
    // A read of the note that started earlier must not bring back the old default.
    liveRevision++;
    setNote(n => n && { ...n, defaultInterpreterGroup: group });
  }

  /** Gives undefined when this app changed the default after the request started. */
  function takeDefaultGroup(request: number, group: DefaultGroup): DefaultGroup {
    if (disposed || request < defaultApplied) return undefined;
    defaultApplied = request;
    applyDefaultGroup(group);
    return group;
  }

  async function readNote() {
    const request = ++defaultReads;
    const fresh = await api<ZeppelinNote>("zeppelin.note.get", { noteId: props.noteId });
    if (fresh?.id !== props.noteId) throw new Error("The server did not return the requested notebook.");
    return { cells: fresh.paragraphs, group: takeDefaultGroup(request, fresh.defaultInterpreterGroup) };
  }

  /** Takes only the default from the note, so a live event during the read does not matter. */
  function readDefaultGroup(): Promise<DefaultGroup> {
    // A read that started before this app changed the default can have the old default.
    if (defaultRead && defaultRead.request > defaultApplied) return defaultRead.answer;
    return startDefaultRead();
  }

  function startDefaultRead(): Promise<DefaultGroup> {
    const answer = readNote().then(({ group }) => group);
    const read = { request: defaultReads, answer };
    defaultRead = read;
    const ended = () => { if (defaultRead === read) defaultRead = undefined; };
    void answer.then(ended, ended);
    return answer;
  }

  /** Zeppelin sends no event when another client changes the default. */
  async function checkDefaultGroup(texts: string[], run: Promise<unknown>) {
    const before = defaultGroup();
    if (!before || !texts.some(usesNoteDefault)) return;
    const known = groups();
    await duringRunCheck(async () => {
      const [after] = await Promise.all([readDefaultGroup(), run]);
      tellChangedDefault(texts, before, after, known);
    });
  }

  async function duringRunCheck(read: () => Promise<unknown>) {
    const check = ++runChecks;
    setOpenRunChecks(open => new Set(open).add(check));
    try {
      await read();
    } catch (e) {
      if (!disposed) console.warn("Cannot check the default interpreter of the note", e);
    } finally {
      setOpenRunChecks(open => new Set([...open].filter(other => other !== check)));
    }
  }

  /** The other client can have changed the default before it started the run. */
  function checkOtherRun(cell: ZeppelinParagraph) {
    const { id, status, text } = cell;
    const starts = isExecuting(status) && !isExecuting(byId().get(id)?.status);
    const isOwn = ownRuns.has(id) || runAllCells().has(id);
    if (isTerminal(status)) ownRuns.delete(id);
    if (!starts || isOwn || !defaultGroup() || !usesNoteDefault(text ?? "")) return;
    // The read that waits starts after this run too.
    if (otherRunsWait) return;
    void duringRunCheck(readAfterOtherRuns);
  }

  /** Run all of another client starts many cells, and each read gets the full note. */
  async function readAfterOtherRuns() {
    const waiting: typeof otherRunsWait = {};
    otherRunsWait = waiting;
    const wait = otherRunsReadAt + OTHER_RUNS_READ_MS - performance.now();
    if (wait > 0) await new Promise<void>(resolve => { waiting.timer = setTimeout(resolve, wait); });
    // A read that is open now can have started before the run, so its answer is not enough.
    if (defaultRead) await defaultRead.answer.catch(() => undefined);
    // A change of the default in this app cancels the wait.
    if (disposed || otherRunsWait !== waiting) return;
    otherRunsWait = undefined;
    otherRunsReadAt = performance.now();
    await startDefaultRead();
  }

  function tellChangedDefault(texts: string[], before: DefaultGroup, after: DefaultGroup, known: InterpreterGroup[] | null) {
    if (disposed || !before || !after || !texts.some(text => changesWithDefault(text, before, after, known))) return;
    const single = known && texts.length === 1 ? interpreterResolver(after, known)(texts[0]) : null;
    reportInfo(`The default interpreter of the note is now ${after}. ` +
      (single ? `The cell ran with ${single}.` : "It applies to the cells without a full interpreter name."));
  }

  async function updateDefaultGroup() {
    try {
      await readDefaultGroup();
    } catch (e) {
      if (!disposed) console.warn("Cannot read the default interpreter of the note", e);
    }
  }

  async function defaultIsSettled(texts: string[]) {
    if (!defaultChange || !texts.some(usesNoteDefault) || await defaultChange) return true;
    if (!disposed) reportInfo("The run did not start, because the default interpreter of the note did not change.");
    return false;
  }

  /** Without a live connection, the app does not know the changes of other clients. */
  async function showsServerText(read: () => Promise<ZeppelinParagraph[]>, changedDuringRead: string) {
    if (live) return true;
    const atStart = snapshotRevs();
    const changed = (await read()).filter(cell => byId().has(cell.id) && (byId().get(cell.id)!.text ?? "") !== (cell.text ?? ""));
    if (disposed) return false;
    if (!changed.length) return true;
    // The answer can be older than an edit that the app saved during the read.
    const unseen = changed.filter(cell => sameRevs(revs(cell.id), atStart.get(cell.id) ?? NO_REVS));
    if (!unseen.length) {
      reportInfo(changedDuringRead);
      return false;
    }
    unseen.forEach(takeUnseenText);
    selectParagraph(unseen[0].id);
    reportInfo("Another client changed the cell. Check the code and run it again.");
    return false;
  }

  function takeUnseenText(server: ZeppelinParagraph) {
    const pid = server.id;
    const editor = handles.get(pid);
    const text = server.text ?? "";
    const edited = drafts.has(pid) || rev(pid) !== savedRev(pid) || (editor && editor.text() !== (byId().get(pid)?.text ?? ""));
    if (edited) return drafts.observe(server);
    editor?.replace(text);
    patchParagraph({ id: pid, title: server.title, text });
  }

  async function readCell(pid: string) {
    const cell = await api<ZeppelinParagraph>("zeppelin.paragraph.get", { noteId: props.noteId, paragraphId: pid });
    return cell?.id === pid ? [cell] : [];
  }

  function tellRefusedOrigin(origin: string) {
    if (toldOrigins.has(origin)) return;
    toldOrigins.add(origin);
    reportInfo(`Zeppelin closed the live connection from ${origin}. Cell output comes every ${SYNC_MS / 1000} seconds. ` +
      "For live output, ask the administrator to add this address to zeppelin.server.allowed.origins.");
  }

  function onLiveEvent(event: LiveEvent) {
    if ((event.op === "NOTE" || event.op === "PARAGRAPH") && event.data.offsets) learnOffsets(serverKey(props.conn), event.data.offsets);
    switch (event.op) {
      case "CLOSED":
        // A short run can finish before the first REST status check.
        liveRevision++;
        needsSnapshot = true;
        live?.close();
        setLive(null);
        liveRetryAt = Date.now() + LIVE_RETRY_MS;
        if (event.data?.refusedOrigin) {
          // The answer stays the same until an administrator changes the server.
          liveRetryAt = Infinity;
          tellRefusedOrigin(event.data.refusedOrigin);
        }
        void syncTick();
        return;
      case "NOTE":
        if (event.data.note) {
          liveRevision++;
          polled.clear();
          const queued = batch();
          if (queued && watcher) {
            const current = event.data.note.paragraphs.find(cell => cell.id === queued.id);
            if (current) watcher.observe(current);
            else watcher.cancel();
          }
          applyServerNote(event.data.note, dirtyIds());
          snapshotTaken();
          setError(null);
          if (!selected()) setSelected(event.data.note.paragraphs[0]?.id ?? null);
          // The run can end while the live connection opens. Then no status event arrives.
          if (serverRunning() || awaitedRun) void checkServerRunning();
        }
        return;
      case "NOTE_MISSING":
        // The list depends on the permissions of the user, so the read of the note decides.
        void resyncNote();
        return;
      case "NOTE_RUNNING_STATUS":
        liveRevision++;
        applyServerRunning(event.data.status);
        notifyWhenRunEnds();
        return;
      case "PROGRESS":
        setRunProgress({ id: event.data.id, percent: event.data.progress });
        return;
      case "ERROR_INFO":
        if (event.data.info) void showLiveError(event.data.info);
        return;
      case "AUTH_INFO":
      case "SESSION_LOGOUT":
        if (event.data.info) reportError(event.data.info);
        live?.close();
        setLive(null);
        liveRetryAt = Date.now() + LIVE_RETRY_MS;
        return;
    }
    const n = note();
    if (!n) return;
    if (event.op === "SAVE_NOTE_FORMS") {
      const { params, forms: changed } = event.data.formsData;
      return takeNoteForms({ noteParams: params, noteForms: changed });
    }
    liveRevision++;
    if (event.op === "PARAGRAPH") {
      const paragraph = receiveLiveCell(event.data.paragraph);
      event = { ...event, data: { paragraph } };
      watcher?.observe(paragraph);
      checkOtherRun(paragraph);
    }
    if (event.op === "PARAGRAPH_REMOVED" && event.data.id === batch()?.id) watcher?.cancel();
    if (event.op === "PARAGRAPH_ADDED") {
      const [paragraph] = recoverAdded([event.data.paragraph]);
      event = { ...event, data: { ...event.data, paragraph } };
    }
    const dirty = dirtyIds();
    setNote({ ...n, paragraphs: applyLiveEvent(n.paragraphs, event, (id) => dirty.has(id)) });
    notifyWhenRunEnds();
  }

  function applyServerNote(server: ZeppelinNote, keep: ReadonlySet<string>) {
    const cells = server.paragraphs.map(receiveLiveCell);
    setNote({ ...server, paragraphs: reconcileNote(paragraphs(), recoverAdded(cells), keep) });
    setReadFromServer(true);
  }

  async function syncTick() {
    // The live connection brings the same data without a request.
    if (disposed || live || syncInFlight) return;
    // A run that can end with a notification is polled also when the user looks at something else.
    const awaitsNotification = !!awaitedRun && props.conn.zeppelinNotify !== false;
    if (!awaitsNotification) {
      if (props.active === false) return;
      try {
        if (!(await getCurrentWindow().isFocused())) return;
      } catch { /* browser: treat as focused */ }
    }
    if (disposed || live || syncInFlight) return;
    if (Date.now() >= liveRetryAt) void connectLive();
    syncInFlight = true;
    try {
      if (needsSnapshot) await resyncNote();
      if (disposed || live) return;
      const revision = liveRevision;
      const jobs = await api<ZeppelinNoteJobs>("zeppelin.note.jobs", { noteId: props.noteId });
      if (!disposed && revision === liveRevision && !live) applyJobs(jobs);
    } catch { /* next tick retries */ }
    finally { syncInFlight = false; }
  }

  function scrollToParagraph(pid: string) {
    const el = blockEls.get(pid);
    const scroller = scrollEl;
    if (!el || !scroller) return;
    const top = el.offsetTop - scroller.scrollTop;
    const view = scroller.clientHeight;
    const visible = top >= 0 && (el.offsetHeight > view ? top < view / 2 : top + el.offsetHeight <= view);
    if (visible) return;
    scroller.scrollTop = Math.max(0, el.offsetTop - view / 3);
  }

  function selectParagraph(pid: string) {
    mountCells.get(pid)?.();
    setSelected(pid);
    scrollToParagraph(pid);
  }

  /** A cell gets its real height only near the visible part, so the cells above the target can still move it. */
  function revealInMovingLayout(id: string) {
    reveal(id);
    const end = performance.now() + LAYOUT_SETTLE_MS;
    const userActs = new AbortController();
    for (const event of ["wheel", "pointerdown", "keydown"]) {
      scrollEl?.addEventListener(event, () => userActs.abort(), { passive: true, signal: userActs.signal });
    }
    const follow = () => {
      if (disposed || userActs.signal.aborted) return;
      if (selected() !== id || performance.now() > end) return userActs.abort();
      scrollToParagraph(id);
      requestAnimationFrame(follow);
    };
    requestAnimationFrame(follow);
  }

  // A search result names a cell by its position in the note.
  createEffect(() => {
    if (!loaded()) return;
    onAppSelection(props.tabKey, (position) => {
      const id = ids()[Number(position) - 1];
      if (id) revealInMovingLayout(id);
    });
  });

  const running = () => serverRunning() || runningCount() > 0;
  const timedCells = createMemo(paragraphs, [], {
    equals: (a, b) => a.length === b.length && a.every((p, i) => p === b[i] || (p.id === b[i].id &&
      p.status === b[i].status && p.dateStarted === b[i].dateStarted && p.dateFinished === b[i].dateFinished)),
  });
  const runKey = `zeppelin.runTimes:${props.tabKey}`;
  let restored: RunRecord[] | undefined;
  try { restored = readRunHistory(runKey); }
  catch { reportInfo("Could not restore local run times."); }
  const [keepTimes, setKeepTimes] = createSignal(restored !== undefined);
  const runs = createMemo<RunRecord[]>(previous => loaded() ? recordRuns(previous, timedCells()) : previous, restored ?? []);
  createEffect(() => {
    if (!keepTimes() || !loaded()) return;
    try { localStorage.setItem(runKey, JSON.stringify(runs())); }
    catch { setKeepTimes(false); reportInfo("Could not save local run times."); }
  });
  function toggleTimes(enabled: boolean) {
    if (!enabled) {
      try { localStorage.removeItem(runKey); }
      catch { return reportInfo("Could not remove local run times."); }
    }
    setKeepTimes(enabled);
  }

  const runStarts = createMemo<ReadonlyMap<string, RunStart>>(last => {
    const cells = readFromServer() ? timedCells() : [];
    return new Map(cells.map(p => [p.id, nextRunStart(last.get(p.id), p.status)]));
  }, new Map());
  const countsTime = createMemo(() => props.active !== false && [...runStarts().values()].some(start => typeof start === "number"));
  createEffect(() => {
    if (!countsTime()) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), RUN_TICK_MS);
    onCleanup(() => clearInterval(timer));
  });
  function elapsedTime(pid: string): number | null {
    const start = runStarts().get(pid);
    return typeof start === "number" ? Math.max(0, now() - start) : null;
  }

  createEffect(() => {
    const progress = runProgress();
    if (progress && !isExecuting(byId().get(progress.id)?.status)) setRunProgress(null);
  });

  trackTask(() => {
    if (!running()) return null;
    const percent = runProgress()?.percent;
    return {
      label: `Running ${Math.max(runningCount(), 1)}/${paragraphs().length} · ${note()?.name ?? "note"}`,
      progress: percent == null ? undefined : percent / PERCENT_MAX,
    };
  });

  function errorParagraphId(): string | undefined {
    if (running()) return undefined;
    const i = firstErrorIndex();
    return i >= 0 ? paragraphs()[i].id : undefined;
  }

  createEffect(() => {
    registerTabStatus(props.tabKey, (
      <Show when={errorParagraphId()}>
        {(pid) => (
          <span class="note-status">
            {"Error in "}
            <a href="#" class="note-status-link" onClick={(e) => { e.preventDefault(); selectParagraph(pid()); }}>
              cell {paragraphs().findIndex((x) => x.id === pid()) + 1}
            </a>
          </span>
        )}
      </Show>
    ));
    registerHeaderActions(props.tabKey, (
      <>
        <button class="icon-btn run-all" title="Run all" onClick={() => void runAll()}><FastForward /></button>
        <button class="icon-btn" title="Stop all" onClick={() => void stopAll()}><Square /></button>
        <span class="header-sep" />
        <button class="icon-btn" title="Previous code location" disabled={!back().length} onClick={() => travel(true)}><ArrowLeft /></button>
        <button class="icon-btn" title="Next code location" disabled={!forward().length} onClick={() => travel(false)}><ArrowRight /></button>
        <button class="icon-btn" title="Find in notebook" onClick={() => { setSymbol(""); setNavigator(navigator() ? undefined : "Find"); }}><Search /></button>
        <span class="header-sep" />
        <button
          class={`icon-btn ${wrap() ? "active" : ""}`}
          title="Soft wrap"
          onClick={() => { const v = !wrap(); setWrap(v); setSetting("zeppelin.wrap", v); }}
        ><WrapText /></button>
        <button class="icon-btn" title="Clear all outputs" onClick={() => void clearOutputs()}><Paintbrush /></button>
        <button class="icon-btn" title="Dependencies and interpreter settings"
          onClick={() => setSettingsOpen(true)}><SettingsIcon /></button>
        <button
          class="icon-btn"
          title="More"
          onClick={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            setMoreAt({ x: r.left, y: r.bottom + 2 });
          }}
        ><Ellipsis /></button>
      </>
    ));
  });
  // Each live event changes the note, and new header buttons during a click lose the click.
  createEffect(() => registerBreadcrumb(props.tabKey, notePath().split("/").filter(Boolean).map((label) => ({ label }))));

  function patchParagraph(p: Partial<ZeppelinParagraph> & { id: string }) {
    const n = note();
    if (!n) return;
    setNote({ ...n, paragraphs: n.paragraphs.map((x) => (x.id === p.id ? { ...x, ...p } : x)) });
  }

  async function notifyRun(title: string, status: string, durationMs: number) {
    const settings = {
      enabled: props.conn.zeppelinNotify !== false,
      thresholdSec: props.conn.zeppelinNotifySec ?? 60,
    };
    let focused = true;
    try {
      focused = await getCurrentWindow().isFocused();
    } catch { /* not in tauri */ }
    if (!shouldNotify(durationMs, settings, focused, props.active !== false)) return;
    try {
      sendNotification({
        title: `Cell finished: ${title}`,
        body: `${status} in ${formatDuration(durationMs)}`,
      });
    } catch { /* notifications unavailable */ }
  }

  function preview(p: ZeppelinParagraph): string {
    const lines = (p.text ?? "").split("\n").map(line => line.trim()).filter(Boolean);
    const code = lines.find(line => !DIRECTIVE_LINE.test(line)) ?? lines[0] ?? "";
    return p.title || code.slice(0, 60);
  }

  const noteTitle = () => note()?.name ?? "note";
  const cellTitle = (p: ZeppelinParagraph) => preview(p) || "Empty cell";

  function postRun(pid: string): Promise<unknown> {
    const cell = byId().get(pid);
    const params = cell && forms.params(cell);
    ownRuns.add(pid);
    const post = api("zeppelin.paragraph.run", { noteId: props.noteId, paragraphId: pid, ...(params && { params }) });
    return post.then(() => { if (params) takeSentForms(pid, params); }, (e) => {
      ownRuns.delete(pid);
      throw e;
    });
  }

  function takeSentForms(pid: string, params: FormValues) {
    const cell = byId().get(pid);
    if (!cell) return;
    // A read that started before the run can have the old values.
    liveRevision++;
    inOneUpdate(() => {
      patchParagraph({ id: pid, settings: { ...cell.settings, params } });
      forms.accepted(cell, params);
    });
  }

  function takeNoteForms(change: Pick<ZeppelinNote, "noteParams" | "noteForms">) {
    // A read that started before the change can have the old values.
    liveRevision++;
    const params = change.noteParams ?? {};
    const sent = sentNoteParams();
    if (sent && Object.entries(sent).every(([name, value]) => sameValue(params[name], value))) sentNoteParamsArrived = true;
    inOneUpdate(() => {
      setNote(n => n && { ...n, ...change });
      // During a save, a broadcast can have the values from before the save. Only the reply can drop an edit.
      if (sent) return;
      forgetTypedValues(params);
      forms.accepted(noteCell(), params);
    });
  }

  function changedValues(params: FormValues): ChangedValue[] {
    const cell = noteCell();
    return Object.entries(params)
      .map(([name, saved]) => ({ name, before: serverValue(cell, name), saved }))
      .filter(({ before, saved }) => !sameValue(before, saved));
  }

  const isReplaced = ({ replaced }: SavedValue, value: unknown) => replaced.some(old => sameValue(old, value));

  function rememberSavedValues(changed: ChangedValue[]) {
    for (const { name, before, saved } of changed) {
      const known = savedDuringRun.get(name) ?? { replaced: [], saved };
      const replaced = isReplaced(known, before) ? known.replaced : [...known.replaced, before];
      savedDuringRun.set(name, { replaced, saved });
    }
  }

  /** A value that the app did not save and did not replace is the change of another client. */
  function forgetReplacedValues(cell: ZeppelinParagraph) {
    for (const [name, value] of savedDuringRun) {
      const current = serverValue(cell, name);
      if (!isReplaced(value, current) && !sameValue(current, value.saved)) savedDuringRun.delete(name);
    }
  }

  /** An edit ends when its value arrives. After that, only this shows that the user chose the value. */
  function forgetTypedValues(params: FormValues) {
    const cell = noteCell();
    for (const name of savedDuringRun.keys()) {
      if (forms.isEdited(cell, name) && sameValue(forms.value(cell, name), params[name])) savedDuringRun.delete(name);
    }
  }

  function repairAfterRun() {
    // The old value can also come from another client after the end of the run. Then it must stay.
    const atEnd: ZeppelinParagraph = { id: props.noteId, settings: { params: noteParams(), forms: noteForms() } };
    noteFormsSave = noteFormsSave.then(() => repairSavedValues(atEnd));
  }

  async function repairSavedValues(atEnd: ZeppelinParagraph): Promise<boolean> {
    const cell = noteCell();
    const isReverted = (name: string, value: SavedValue) => [atEnd, cell]
      .map(state => serverValue(state, name))
      .every(current => isReplaced(value, current) && !sameValue(current, value.saved));
    const reverted = [...savedDuringRun].filter(([name, value]) => isReverted(name, value) && !forms.isEdited(cell, name));
    // If the save fails, the value stays in the field.
    reverted.forEach(([name, { saved }]) => forms.edit(cell, name, saved));
    const values = Object.fromEntries(reverted.map(([name, { saved }]) => [name, saved]));
    const repaired = !reverted.length || await sendNoteForms({ ...noteParams(), ...values });
    // The end of each other cell can put the old values back again.
    if (!runningCount()) savedDuringRun.clear();
    return repaired;
  }

  function takeSavedNoteForms(sent: FormValues) {
    inOneUpdate(() => {
      // After the broadcast of the sent values, a newer change of another client can arrive before the reply.
      if (!sentNoteParamsArrived) takeNoteForms({ noteParams: sent });
      forms.accepted(noteCell(), sent);
    });
  }

  function discardNoteForms() {
    const cell = noteCell();
    forms.accepted(cell, forms.params(cell) ?? {});
  }

  let noteFormsSave = Promise.resolve(true);
  /** Each request replaces all values, so the requests must arrive in order. */
  function saveNoteForms(): Promise<boolean> {
    noteFormsSave = noteFormsSave.then(() => sendNoteForms(forms.params(noteCell())));
    return noteFormsSave;
  }

  async function sendNoteForms(params: FormValues | undefined): Promise<boolean> {
    if (!params) return true;
    if (!live) {
      if (!disposed) reportError(`The values for all cells were not saved. ${LIVE_CLOSED}`);
      return false;
    }
    const changed = changedValues(params);
    const startedDuringRun = runningCount() > 0;
    sentNoteParamsArrived = false;
    setSentNoteParams(params);
    try {
      await live.saveNoteParams(params);
      if (startedDuringRun || runningCount() > 0) rememberSavedValues(changed);
      takeSavedNoteForms(params);
      return true;
    } catch (e) {
      if (!disposed) reportError(`The values for all cells were not saved. ${e}`);
      return false;
    } finally {
      setSentNoteParams(undefined);
    }
  }

  async function runParagraph(pid: string) {
    const p = paragraphs().find((x) => x.id === pid);
    if (!p || batch() || isExecuting(p.status) || submittingAll || submitting.has(pid) || stoppingAll || cancelling.has(pid)) return;
    if (isDisabled(p)) return reportInfo(DISABLED_CELL);
    const requested = handles.get(pid)?.text() ?? p.text ?? "";
    if (!hasCode(requested, p.config)) return reportInfo("The cell is empty.");
    const beforeStop = stopRevision;
    submitting.add(pid);
    const started = Date.now();
    let sent = false;
    try {
      // Zeppelin refuses the run if it gets the run before the change that enables the cell.
      await configSaves.get(pid);
      if (!await defaultIsSettled([requested]) || !await saveNoteForms()) return;
      if (!await flushParagraph(pid) || !await showsServerText(() => readCell(pid), CELL_CHANGED_DURING_SAVE) || disposed || beforeStop !== stopRevision) return;
      const current = byId().get(pid);
      if (!current || isExecuting(current.status)) return;
      if (isDisabled(current)) return reportInfo(DISABLED_CELL);
      if (drafts.has(pid) || (current.text ?? "") !== requested || (handles.get(pid)?.text() ?? requested) !== requested) {
        return reportInfo(CELL_CHANGED_DURING_SAVE);
      }
      polled.delete(pid);
      patchParagraph({ id: pid, status: "PENDING", results: null, dateStarted: null, dateFinished: null });
      // A reply to a request from before the run must not bring back the old status.
      liveRevision++;
      sent = true;
      const post = postRun(pid);
      cellPosts.set(pid, post);
      void checkDefaultGroup([requested], post);
      await post;
      liveRevision++;
      // Runs that overlap give one notification.
      awaitedRun = { started: awaitedRun?.started ?? started, ids: [...(awaitedRun?.ids ?? []), pid] };
      notifyWhenRunEnds();
      if (live) void readSilentFailure(pid);
      void syncTick();
    } catch (e) {
      if (handleParagraphError(pid, e)) return notifyWhenRunEnds();
      if (!sent) return reportError(`The run did not start. ${e}`);
      patchParagraph({ id: pid, status: "ERROR", results: { code: "ERROR", msg: [{ type: "TEXT", data: String(e) }] } });
      void notifyRun(cellTitle(p), "ERROR", Date.now() - started);
      notifyWhenRunEnds();
    } finally {
      cellPosts.delete(pid);
      submitting.delete(pid);
    }
  }

  /** Zeppelin sends no event when the run of a failed cell fails before it starts. */
  async function readSilentFailure(pid: string) {
    const isWaiting = () => !disposed && byId().get(pid)?.status === "PENDING";
    await new Promise(resolve => setTimeout(resolve, SILENT_FAILURE_MS));
    if (!isWaiting()) return;
    try {
      const p = await api<ZeppelinParagraph>("zeppelin.paragraph.get", { noteId: props.noteId, paragraphId: pid });
      if (!isWaiting() || p?.id !== pid || p.status !== "ERROR") return;
      patchParagraph({ id: pid, status: p.status, results: p.results, dateUpdated: p.dateUpdated, dateStarted: p.dateStarted, dateFinished: p.dateFinished });
      notifyWhenRunEnds();
    } catch (e) {
      if (!disposed) handleParagraphError(pid, e);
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
    const stopsQueue = batch()?.id === pid;
    try {
      const post = cellPosts.get(pid);
      if (post) await post.catch(() => undefined);
      if (stoppingAll) return;
      if (batch()?.id === pid) {
        stopping = true;
        if (!watcher) return;
        await submission?.catch(() => undefined);
        if (stoppingAll) return;
      }
      await api("zeppelin.paragraph.cancel", { noteId: props.noteId, paragraphId: pid });
      if (stopsQueue) checkpoint();
      void load();
    } catch (e) {
      if (handleParagraphError(pid, e)) return;
      reportError(e);
    } finally {
      cancelling.delete(pid);
      if (batch()?.id === pid) watcher?.cancel();
    }
  }

  async function addParagraph(index?: number) {
    await insertCells([{ text: "", title: "" }], index);
  }

  async function inspect(text: string) {
    if (inspecting() || inserting || batch() || running() || submittingAll || submitting.size) {
      return reportInfo("Wait for the current operation to finish.");
    }
    if (text.includes("${") || text.includes(";")) return reportError("This name cannot be used in a generated cell.");
    setInspecting(true);
    try {
      const noteId = props.noteId;
      const id = await api<string>("zeppelin.paragraph.add", { noteId, title: "Data explorer", text });
      if (disposed) return;
      if (!id || typeof id !== "string") throw new Error("Zeppelin did not confirm the new cell.");
      const cell = await api<ZeppelinParagraph>("zeppelin.paragraph.get", { noteId, paragraphId: id });
      if (disposed) return;
      if (cell.id !== id || cell.text !== text || isExecuting(cell.status) || isTerminal(cell.status)) {
        throw new Error("The inspection cell changed. Check it before running.");
      }
      const n = note();
      if (n && !byId().has(id)) setNote({ ...n, paragraphs: [...n.paragraphs, drafts.recover(cell)] });
      if (byId().get(id)?.text !== text || dirtyIds().has(id) || running() || batch()) {
        throw new Error("The notebook changed. Check the inspection cell before running.");
      }
      selectParagraph(id);
      await runParagraph(id);
    } catch (error) {
      reportError(error);
      if (!disposed) load();
    } finally {
      setInspecting(false);
    }
  }

  function copyCell(p: ZeppelinParagraph) {
    return { title: p.title ?? "", text: handles.get(p.id)?.text() ?? p.text ?? "", config: copyConfig(p) };
  }

  function copyConfig(p: ZeppelinParagraph) {
    if (!p.config?.editorHide || isHidden(p, "code")) return p.config ?? undefined;
    return { ...p.config, editorHide: false };
  }

  async function insertCells(cells: CellCopy[], index?: number) {
    if (inserting || !cells.length) return false;
    inserting = true;
    let count = 0;
    try {
      for (const cell of cells) {
        if (disposed) return false;
        const added = await api<unknown>("zeppelin.paragraph.add", {
          noteId: props.noteId, ...cell, ...(index === undefined ? {} : { index: index + count }),
        });
        if (typeof added !== "string" || !added) throw new Error("Zeppelin did not return a new cell ID.");
        if (!count) {
          pendingFocus = added;
          if (byId().has(added)) {
            mountCells.get(added)?.();
            if (pendingFocus && handles.has(added)) registerEditor(added, handles.get(added)!);
          }
        }
        count++;
      }
      return true;
    } catch (e) {
      reportError(`Confirmed ${count} of ${cells.length} inserts. Check the notebook before retrying. ${e}`);
      return false;
    } finally {
      inserting = false;
      if (!disposed) void load();
    }
  }

  async function splitCell(pid: string) {
    const cell = byId().get(pid);
    const cursor = handles.get(pid)?.cursor();
    if (!cell || cursor === undefined || isExecuting(cell.status) || batch()) return;
    const original = copyCell(cell).text;
    const parts = splitParagraph(original, cursor);
    if (!parts) return reportInfo("Place the cursor between two non-empty parts of the code.");
    if (!await flushParagraph(pid) || disposed || dirtyIds().has(pid) || byId().get(pid)?.text !== original) return;
    // Insert first. A failed insert must never cut code from the original cell.
    if (!await insertCells([{ title: "", text: parts.second, config: copyConfig(cell) }], ids().indexOf(pid) + 1)) return;
    if (disposed || dirtyIds().has(pid) || byId().get(pid)?.text !== original || isExecuting(byId().get(pid)?.status)) {
      return reportInfo("The original changed during the split. Both copies were kept.");
    }
    handles.get(pid)?.replace(parts.first);
    await editText(pid, parts.first);
  }

  // Two adjacent cells share a place, so only the last cell has a mark after it.
  const dropMark = (index: number) => {
    if (dropIndex() === index) return "drop-before";
    return dropIndex() === index + 1 && index === ids().length - 1 ? "drop-after" : "";
  };

  const cellLayout: CellLayout = {
    ids: () => ids(),
    element: pid => blockEls.get(pid),
    beside: pid => !narrow() && columnWidth(byId().get(pid)?.config) < FULL_WIDTH_COLUMNS,
    scroller: () => scrollEl,
  };

  async function moveParagraph(pid: string, delta: number) {
    const n = note();
    if (!n) return;
    const index = n.paragraphs.findIndex((p) => p.id === pid);
    const target = index + delta;
    if (target < 0 || target >= n.paragraphs.length) return;
    const reordered = [...n.paragraphs];
    reordered.splice(target, 0, ...reordered.splice(index, 1));
    setNote({ ...n, paragraphs: reordered });
    try {
      await api("zeppelin.paragraph.move", { noteId: props.noteId, paragraphId: pid, index: target });
    } catch (e) {
      reportError(e);
    }
    void load();
  }

  let joining = false;
  async function joinWithNext(pid: string) {
    if (joining) return;
    joining = true;
    try {
      await joinCells(pid);
    } finally {
      joining = false;
    }
  }

  async function joinCells(pid: string) {
    const ps = paragraphs();
    const i = ps.findIndex((p) => p.id === pid);
    if (i < 0 || i + 1 >= ps.length) return;
    const [first, second] = [ps[i], ps[i + 1]].map(p => copyCell(p).text);
    if (joinParagraphText(first, second, note()?.defaultInterpreterGroup) === null) return reportInfo(JOIN_REFUSED);
    const hasResults = (ps[i + 1].results?.msg?.length ?? 0) > 0;
    if (hasResults && !(await confirmDialog({
      title: "Join cells?",
      message: "The next cell has results. The join deletes that cell and its results.",
      confirmLabel: "Join",
      danger: true,
    }))) return;
    const saved = await Promise.all([flushParagraph(ps[i].id), flushParagraph(ps[i + 1].id)]);
    if (disposed || !saved.every(Boolean)) return;
    const a = byId().get(pid);
    const b = byId().get(ps[i + 1].id);
    if (!a || !b || ids()[ids().indexOf(pid) + 1] !== b.id) return;
    const pending = dirtyIds();
    if (pending.has(a.id) || pending.has(b.id) || isExecuting(a.status) || isExecuting(b.status)) {
      return reportInfo("Wait for both cells to finish saving and running before joining.");
    }
    const merged = joinParagraphText(a.text ?? "", b.text ?? "", note()?.defaultInterpreterGroup);
    if (merged === null) return reportInfo(JOIN_REFUSED);
    const joinedRev = rev(a.id) + 1;
    const secondRev = rev(b.id);
    const unchanged = (cell: ZeppelinParagraph | undefined, expected: ZeppelinParagraph) =>
      cell?.id === expected.id && (cell.text ?? "") === (expected.text ?? "") &&
      (cell.title ?? "") === (expected.title ?? "") && !isExecuting(cell.status);
    const joined = { ...a, text: merged };
    const canDelete = () => {
      const dirty = dirtyIds();
      return !disposed && ids()[ids().indexOf(pid) + 1] === b.id &&
        !dirty.has(pid) && !dirty.has(b.id) && rev(pid) === joinedRev && rev(b.id) === secondRev &&
        unchanged(byId().get(pid), joined) && unchanged(byId().get(b.id), b);
    };
    const stopped = "The join stopped. Check both cells. The app did not delete the second cell.";
    try {
      handles.get(a.id)?.replace(merged);
      await editText(a.id, merged);
      if (!canDelete()) return reportInfo(stopped);
      // REST polling can miss another writer's edits until the next notebook refresh.
      const [first, second] = await Promise.all([a.id, b.id].map(paragraphId =>
        api<ZeppelinParagraph>("zeppelin.paragraph.get", { noteId: props.noteId, paragraphId })));
      if (!canDelete() || !unchanged(first, joined) || !unchanged(second, b)) return reportInfo(stopped);
      await api("zeppelin.paragraph.delete", { noteId: props.noteId, paragraphId: b.id });
    } catch (e) {
      reportError(e);
    } finally {
      if (!disposed) load();
    }
  }

  const collapse = (collapsed: boolean): ConfigChange["apply"] =>
    config => ({ ...config, editorHide: collapsed, tableHide: collapsed });

  function setCollapsed(p: ZeppelinParagraph, collapsed: boolean) {
    changeConfig([p.id], collapse(collapsed));
  }

  function setEnabled(pid: string, enabled: boolean) {
    changeConfig([pid], config => ({ ...config, enabled }));
  }

  function setColumns(pid: string, columns: number) {
    if (columnWidth(byId().get(pid)?.config) === columns) return;
    changeConfig([pid], config => ({ ...config, colWidth: columns }));
  }

  function changeConfig(pids: string[], apply: ConfigChange["apply"], isOptional = false) {
    const added = pids.map(pid => ({ pid, apply, isOptional }));
    setConfigChanges(changes => [...changes, ...added]);
    added.forEach(queueConfigSave);
  }

  function queueConfigSave(change: ConfigChange) {
    // Each request has the full config, so the requests of one cell must arrive in order.
    const previous = configSaves.get(change.pid);
    const save = previous ? previous.then(() => saveConfigChange(change)) : saveConfigChange(change);
    configSaves.set(change.pid, trackSave(connectionId, save));
  }

  async function saveConfigChange(change: ConfigChange) {
    const { pid, apply } = change;
    // The newest config without the later changes. Each of them has its own request.
    const changed = () => {
      const cell = note()?.paragraphs.find(p => p.id === pid);
      return cell && apply(cell.config ?? {});
    };
    let saved = false;
    try {
      const config = changed();
      if (!config) return;
      await api("zeppelin.paragraph.config", { noteId: props.noteId, paragraphId: pid, config });
      saved = true;
      // A read that started before the end of the save can have the old config.
      liveRevision++;
    } catch (e) {
      if (!handleParagraphError(pid, e) && !change.isOptional) reportError(e);
    } finally {
      inOneUpdate(() => {
        if (saved) patchParagraph({ id: pid, config: changed() });
        setConfigChanges(changes => changes.filter(item => item !== change));
      });
    }
  }

  async function clearOutputs() {
    const n = note();
    if (!n) return;
    const confirmed = await confirmDialog({
      title: "Clear all outputs?",
      message: "The results of all cells in this note are removed.",
      confirmLabel: "Clear",
      danger: true,
    });
    if (!confirmed || disposed) return;
    const original = new Map(n.paragraphs.map(p => [p.id, p]));
    function sameOutput(cell: ZeppelinParagraph) {
      const prior = original.get(cell.id);
      if (!prior || prior.dateStarted !== cell.dateStarted || prior.dateFinished !== cell.dateFinished) return false;
      if (prior.results === cell.results) return true;
      const before = prior.results?.msg ?? [];
      const after = cell.results?.msg ?? [];
      return prior.results?.code === cell.results?.code && before.length === after.length &&
        before.every((msg, i) => msg.type === after[i].type && msg.data === after[i].data);
    }
    if (paragraphs().length !== original.size || !paragraphs().every(sameOutput)) {
      return reportInfo("The notebook changed. Check the outputs before clearing them.");
    }
    try {
      await api("zeppelin.note.clear", { noteId: props.noteId });
      if (disposed) return;
      setNote(current => current && { ...current, paragraphs: current.paragraphs.map(p =>
        sameOutput(p) ? { ...p, results: null } : p) });
    } catch (e) {
      reportError(e);
    }
  }

  const isHidden = (p: ZeppelinParagraph, part: HiddenPart) =>
    hidden()[p.id]?.[part] ?? p.config?.[HIDE_SETTINGS[part]] === true;

  const isEmptyCell = (p: ZeppelinParagraph) =>
    isHidden(p, "code") && (isHidden(p, "result") || !p.results?.msg?.length) && !isExecuting(p.status);

  function hideHere(pids: string[], part: HiddenPart, hide: boolean) {
    setHidden(all => ({ ...all, ...Object.fromEntries(pids.map(pid => [pid, { ...all[pid], [part]: hide }])) }));
  }

  /** The note keeps its setting. */
  function showCode(pid: string) {
    const p = byId().get(pid);
    if (p && isHidden(p, "code")) hideHere([pid], "code", false);
  }

  async function editCode(pid: string) {
    showCode(pid);
    await handles.get(pid)?.focus("end");
  }

  function hideInNote(p: ZeppelinParagraph, part: HiddenPart, hide: boolean) {
    hideHere([p.id], part, hide);
    const setting = HIDE_SETTINGS[part];
    const changed = { ...p.config, [setting]: hide };
    // A cell with the two settings is collapsed, and then its form fields are not visible.
    if ((p.config?.[setting] === true) === hide || isCollapsed(changed)) return;
    changeConfig([p.id], config => ({ ...config, [setting]: hide }));
  }

  function collapseAll(collapsed: boolean) {
    changeConfig(ids(), collapse(collapsed));
  }

  async function runCells(cells: ZeppelinParagraph[]) {
    if (batch() || submittingAll || submitting.size || stoppingAll || cancelling.size || running()) return reportInfo("Wait for the current run to finish.");
    const plan = cells.filter(p => p.config?.enabled !== false).map(p => ({
      id: p.id, text: handles.get(p.id)?.text() ?? p.text ?? "", config: p.config,
    })).filter(p => hasCode(p.text, p.config));
    if (!plan.length) return reportInfo("No enabled cells with code to run.");
    if (plan.some(p => drafts.reviews().has(p.id))) return reportInfo("Resolve the selected drafts first.");
    const layout = ids();
    const planned = new Set(plan.map(p => p.id));
    const started = Date.now();
    const notifyEnd = (status: string) => void notifyRun(noteTitle(), status, Date.now() - started);
    stopping = false;
    try {
      setBatch({ index: 0, total: plan.length, id: plan[0].id, planned });
      if (!await defaultIsSettled(plan.map(p => p.text)) || !await saveNoteForms()) return;
      const startDefault = defaultGroup();
      for (const [index, { id, text }] of plan.entries()) {
        if (ids() !== layout) {
          notifyEnd("ABORT");
          return reportInfo("Queue stopped. The notebook order changed.");
        }
        setBatch({ index, total: plan.length, id, planned });
        await configSaves.get(id);
        const saved = await flushParagraph(id);
        if (saved && !await showsServerText(() => readCell(id), QUEUE_CELL_CHANGED)) return notifyEnd("ABORT");
        if (saved && !stopping && startDefault && usesNoteDefault(text)) await updateDefaultGroup();
        if (stopping || disposed) return;
        if (plan.slice(index).some(p => changesWithDefault(p.text, startDefault, defaultGroup(), groups()))) {
          notifyEnd("ABORT");
          return reportInfo(`Queue stopped. The default interpreter of the note changed to ${defaultGroup()}.`);
        }
        const cell = byId().get(id);
        if (ids() !== layout || !saved || !cell || drafts.has(id) || (cell.text ?? "") !== text || cell.config?.enabled === false || isExecuting(cell.status)) {
          notifyEnd("ABORT");
          return reportInfo(QUEUE_CELL_CHANGED);
        }
        watcher = watchRun(cell, async () => {
          const current = watcher;
          const revision = liveRevision;
          const p = await api<ZeppelinParagraph>("zeppelin.paragraph.get", { noteId: props.noteId, paragraphId: id });
          if (p.id !== id) throw new Error("The server returned another cell.");
          if (current === watcher && !stopping && revision === liveRevision) {
            patchParagraph({ id, status: p.status, settings: p.settings, results: p.results, dateUpdated: p.dateUpdated, dateStarted: p.dateStarted, dateFinished: p.dateFinished });
          }
          return p;
        });
        checkpoint(id);
        submission = postRun(id);
        await submission;
        submission = undefined;
        watcher.accepted();
        const status = await watcher.promise;
        if (stopping || disposed) return;
        if (status !== "UNKNOWN") checkpoint();
        if (status !== "FINISHED") {
          // The watcher also stops when another user removes the cell.
          if (byId().has(id)) notifyEnd(status);
          return reportError(`Queue stopped at cell ${ids().indexOf(id) + 1}. ${QUEUE_ENDS[status] ?? QUEUE_ENDS.UNKNOWN}`);
        }
        watcher = undefined;
      }
      reportSuccess(`Finished ${counted(plan.length, "cell")}`);
      notifyEnd("FINISHED");
    } catch (error) {
      if (!stopping && !disposed && !is404(error)) notifyEnd("ERROR");
      reportError(error);
    } finally {
      watcher?.cancel();
      watcher = undefined;
      submission = undefined;
      setBatch(undefined);
    }
  }

  async function runAll() {
    if (submittingAll) return;
    if (batch() || submitting.size || stoppingAll || cancelling.size || running()) return reportInfo("Wait for the current run to finish.");
    submittingAll = true;
    try {
      const beforeStop = stopRevision;
      const plan = paragraphs().map(p => ({
        id: p.id, text: handles.get(p.id)?.text() ?? p.text ?? "", disabled: p.config?.enabled === false,
      }));
      setRunAllCells(new Map(paragraphs().filter((p, i) => !isDisabled(p) && hasCode(plan[i].text, p.config)).map(p => [p.id, p])));
      await Promise.all(configSaves.values());
      const texts = plan.filter(p => !p.disabled).map(p => p.text);
      if (!await defaultIsSettled(texts) || !await saveNoteForms()) return;
      const saved = await Promise.all(plan.map(p => flushParagraph(p.id)));
      if (disposed || beforeStop !== stopRevision) return;
      if (running()) return reportInfo("Wait for the current run to finish.");
      if (!saved.every(Boolean) || dirtyIds().size) {
        return reportInfo("Run all did not start. Save or resolve the edited cells first.");
      }
      const before = defaultGroup();
      const known = groups();
      let serverDefault: DefaultGroup;
      const readCells = async () => {
        const { cells, group } = await readNote();
        serverDefault = group;
        return cells;
      };
      if (!await showsServerText(readCells, NOTE_CHANGED_DURING_SAVE) || disposed || beforeStop !== stopRevision) return;
      const current = paragraphs();
      if (current.length !== plan.length || plan.some(({ id, text, disabled }, i) =>
        current[i].id !== id || (current[i].text ?? "") !== text || (handles.get(id)?.text() ?? text) !== text ||
        (current[i].config?.enabled === false) !== disabled)) {
        return reportInfo(NOTE_CHANGED_DURING_SAVE);
      }
      // The run of a note cannot send form values. The server would use the saved values.
      const changedForms = current.findIndex(p => !isDisabled(p) && forms.isChanged(p));
      if (changedForms >= 0) {
        selectParagraph(current[changedForms].id);
        return reportInfo(`Run all did not start. Cell ${changedForms + 1} has changed form values. ` +
          "Run this cell first, or set the old values again.");
      }
      const started = Date.now();
      submission = api("zeppelin.note.runAll", { noteId: props.noteId });
      if (!serverDefault) void checkDefaultGroup(texts, submission);
      await submission;
      submission = undefined;
      tellChangedDefault(texts, before, serverDefault, known);
      if (disposed || beforeStop !== stopRevision) return;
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
    const revision = liveRevision;
    try {
      const jobs = await api<ZeppelinNoteJobs>("zeppelin.note.jobs", { noteId: props.noteId });
      if (disposed) return;
      if (revision === liveRevision) {
        applyJobs(jobs);
        // An answer with other cells does not end the run.
        if (!awaitedRun || running()) return;
      }
    } catch (e) {
      if (disposed) return;
      if (!live) throw e;
    }
    // Without a live connection, the sync tick reads the status again.
    if (live) await checkServerRunning();
  }

  function paragraphItems(p: ZeppelinParagraph): MenuItem[] {
    // Another user can remove the cell while its menu is open.
    const atCell = (action: (index: number) => unknown) => () => {
      const index = ids().indexOf(p.id);
      if (index >= 0) void action(index);
    };
    const isFirst = ids()[0] === p.id;
    const isLast = ids().at(-1) === p.id;
    return [
      { label: "Run Above", disabled: isFirst, onClick: atCell(index => runCells(paragraphs().slice(0, index))) },
      { label: "Run Through This Cell", onClick: atCell(index => runCells(paragraphs().slice(0, index + 1))) },
      { label: "Run Below", disabled: isLast, onClick: atCell(index => runCells(paragraphs().slice(index + 1))) },
      { label: "Restart Interpreter…", onClick: () => void restartCellInterpreter(p.id) },
      { label: "", separator: true },
      { label: "Duplicate Cell", onClick: atCell(index => insertCells([copyCell(p)], index + 1)) },
      { label: "Split at Cursor", disabled: handles.get(p.id)?.cursor() === undefined || isExecuting(p.status) || !!batch(),
        onClick: () => void splitCell(p.id) },
      { label: copies().length ? `Paste Below (${copies().length})` : "Paste Below", disabled: !copies().length,
        onClick: atCell(index => insertCells(copies(), index + 1)) },
      { label: "Move Up", disabled: isFirst, onClick: () => void moveParagraph(p.id, -1) },
      { label: "Move Down", disabled: isLast, onClick: () => void moveParagraph(p.id, 1) },
      { label: "", separator: true },
      { label: isHidden(p, "code") ? "Show Code" : "Hide Code", onClick: () => hideInNote(p, "code", !isHidden(p, "code")) },
      { label: isHidden(p, "result") ? "Show Result" : "Hide Result", onClick: () => hideInNote(p, "result", !isHidden(p, "result")) },
      { label: isDisabled(p) ? "Enable Cell" : "Disable Cell", disabled: isExecuting(p.status),
        onClick: () => setEnabled(p.id, isDisabled(p)) },
      { label: "Width", submenu: WIDTH_CHOICES.map(([label, columns]) => ({
        label, checked: columnWidth(p.config) === columns, onClick: () => setColumns(p.id, columns),
      })) },
      { label: "Local History", onClick: () => setHistoryCell(p.id) },
      { label: "", separator: true },
      { label: "Delete…", danger: true, onClick: () => void deleteParagraph(p.id) },
    ];
  }

  /** The app can have an old default after a change of another client or during a change of this app. */
  async function settleDefaultGroup(pid: string) {
    const p = byId().get(pid);
    if (disposed || !p || !defaultGroup() || !usesNoteDefault(copyCell(p).text)) return;
    await defaultChange;
    await updateDefaultGroup();
  }

  async function restartCellInterpreter(pid: string) {
    try {
      const available = await knownGroups();
      await settleDefaultGroup(pid);
      const p = byId().get(pid);
      if (disposed || !p) return;
      const interpreter = resolveInterpreter(copyCell(p).text, defaultGroup(), available);
      if (!interpreter) return reportError("Zeppelin did not give the default interpreter of the note.");
      const setting = available.find(({ name }) => name === interpreter.split(".")[0]);
      if (!setting) return reportError(`Zeppelin does not have the interpreter "${interpreter}".`);
      const confirmed = await confirmDialog({
        title: `Restart the interpreter "${setting.name}"?`,
        message: "Its running cells stop, and its variables are lost. Other notes can use the same interpreter.",
        confirmLabel: "Restart", danger: true,
      });
      if (!confirmed || disposed) return;
      await restartInterpreter(api, setting.id, props.noteId);
    } catch (e) {
      if (!disposed) reportError(e);
    }
  }

  const interpreterLocked = (p: ZeppelinParagraph) => isExecuting(p.status) || !!batch()?.planned.has(p.id) || runAllCells().has(p.id);

  createEffect<ReadonlySet<string>>(active => {
    const waiting = runAllCells();
    if (!waiting.size) return new Set();
    const next = new Set(active);
    const finished = paragraphs().filter(p => {
      const before = waiting.get(p.id);
      if (!before) return false;
      if (isExecuting(p.status)) next.add(p.id);
      return isTerminal(p.status) &&
        (next.has(p.id) || p.dateStarted !== before.dateStarted || p.dateFinished !== before.dateFinished);
    });
    if (finished.length) setRunAllCells(new Map([...waiting].filter(([id]) => !finished.some(p => p.id === id))));
    return next;
  }, new Set<string>());

  function defaultChangeBlock(): string | undefined {
    if (!live) return LIVE_CLOSED;
    if (batch() || submittingAll || submitting.size || running()) return WAIT_FOR_RUN;
    return defaultChange && WAIT_FOR_DEFAULT;
  }

  async function openInterpreterMenu(pid: string, button: HTMLElement) {
    setSelected(pid);
    if (menuLoading() === pid) return;
    const { left, bottom } = button.getBoundingClientRect();
    setMenuLoading(pid);
    // The menu does not wait for this read.
    const read = defaultGroup() ? updateDefaultGroup() : undefined;
    try {
      const available = await knownGroups();
      const p = byId().get(pid);
      if (disposed || !p || menuLoading() !== pid || interpreterLocked(p)) return;
      const shownDefault = defaultGroup();
      const menu = { x: left, y: bottom + 2, items: interpreterItems(p, available) };
      setInterpreterMenu(menu);
      void read?.then(() => { if (defaultGroup() !== shownDefault) refreshMenu(menu, pid, available); });
    } catch (e) {
      if (!disposed) reportError(e);
    } finally {
      setMenuLoading(current => current === pid ? undefined : current);
    }
  }

  function refreshMenu(menu: InterpreterMenu, pid: string, available: InterpreterGroup[]) {
    const p = byId().get(pid);
    if (p && interpreterMenu() === menu) setInterpreterMenu({ ...menu, items: interpreterItems(p, available) });
  }

  function interpreterItems(p: ZeppelinParagraph, available: InterpreterGroup[]): MenuItem[] {
    const { text } = copyCell(p);
    const noteDefault = defaultGroup();
    const current = fullInterpreterName(resolveInterpreter(text, noteDefault, available), available);
    const choices = available.map((group): MenuItem => {
      const items = group.interpreters.map(name => `${group.name}.${name}`).map(name => ({
        label: name, checked: name === current, onClick: () => void switchInterpreter(p.id, name),
      }));
      if (items.length === 1) return items[0];
      return { label: group.name, checked: items.some(item => item.checked), submenu: items };
    });
    const blocked = defaultChangeBlock();
    // Zeppelin 0.8 has no default group. There, a save of the default removes the other bindings of the note.
    if (!noteDefault) return choices;
    return [
      { label: `Note Default (${noteDefault})`, checked: !hasInterpreter(text), onClick: () => void switchInterpreter(p.id, null) },
      { label: "", separator: true },
      ...choices,
      { label: "", separator: true },
      { label: "Change Note Default", disabled: !!blocked, title: blocked, submenu: available.map(({ name }) => ({
        label: name, checked: name === noteDefault, onClick: () => void changeDefaultInterpreter(name),
      })) },
    ];
  }

  /** A null name selects the default of the note. */
  async function switchInterpreter(pid: string, choice: string | null) {
    const p = byId().get(pid);
    if (!p) return;
    if (interpreterLocked(p)) return reportInfo("Wait for the cell to finish before you change its interpreter.");
    const { text } = copyCell(p);
    const name = choice ?? noteDefaultName(text, defaultGroup() ?? "");
    const next = withInterpreter(text, name);
    if (next === text) return;
    const editor = handles.get(pid);
    if (!editor) return editText(pid, next);
    const { to, insert } = interpreterChange(text, name);
    const cursor = Math.max(codeStart(next), (editor.cursor() ?? 0) - to + insert.length);
    if (!await editor.select(0, to, text, insert)) return reportInfo("The cell changed. Choose the interpreter again.");
    await editor.select(cursor, cursor, next);
    await editor.flush();
  }

  function changeDefaultInterpreter(group: string) {
    const blocked = defaultChangeBlock();
    if (!live || blocked) return reportInfo(blocked ?? LIVE_CLOSED);
    // The runs that ended before this change used the old default.
    setOpenRunChecks(new Set<number>());
    clearTimeout(otherRunsWait?.timer);
    otherRunsWait = undefined;
    defaultChange = saveDefaultGroup(live, group).finally(() => { defaultChange = undefined; });
  }

  async function saveDefaultGroup(session: LiveSession, group: string): Promise<boolean> {
    let failure: unknown;
    try {
      await session.setDefaultInterpreter(group);
    } catch (e) {
      failure = e;
    }
    if (disposed) return false;
    // A read that started before the change can have the old default.
    defaultApplied = ++defaultReads;
    liveRevision++;
    if (!failure) applyDefaultGroup(group);
    // The reply can be late or missing after a successful change, so the note on the server decides.
    const checked = await readDefaultGroup().then(() => true, () => false);
    if (disposed) return false;
    if (defaultGroup() === group && (checked || !failure)) return true;
    reportError(failure ?? `Zeppelin did not change the default interpreter of the note. It is ${defaultGroup()}.`);
    return false;
  }

  function markDeleting(pid: string, pending: boolean) {
    const next = new Set(deleting());
    if (pending) next.add(pid);
    else next.delete(pid);
    setDeleting(next);
  }

  async function deleteParagraph(pid: string) {
    if (deleting().has(pid)) return;
    const confirmed = await confirmDialog({ title: `Delete cell ${ids().indexOf(pid) + 1}?`, confirmLabel: "Delete", danger: true });
    if (!confirmed || disposed || deleting().has(pid) || !byId().has(pid)) return;
    // The live event can remove the cell before the response, so keep the order from before.
    const order = ids();
    markDeleting(pid, true);
    try {
      await api("zeppelin.paragraph.delete", { noteId: props.noteId, paragraphId: pid });
      forgetDeleted(pid, order);
    } catch (e) {
      reportError(e);
    } finally {
      markDeleting(pid, false);
      if (!disposed) load();
    }
  }

  function forgetDeleted(pid: string, order: string[]) {
    removed404.add(pid);
    clearTimeout(titleTimers.get(pid));
    titleTimers.delete(pid);
    const n = note();
    if (n) setNote({ ...n, paragraphs: n.paragraphs.filter((p) => p.id !== pid) });
    if (selected() === pid) {
      const index = order.indexOf(pid);
      const neighbors = [...order.slice(index + 1), ...order.slice(0, index).reverse()];
      setSelected(neighbors.find(id => byId().has(id)) ?? null);
    }
    // Removing the cell closes its editor, which can write the draft again. Discard it last.
    drafts.discard(pid);
    refreshDrafts(count => count + 1);
  }

  async function stopAll() {
    if (stoppingAll) return;
    stoppingAll = true;
    stopRevision++;
    const stopsQueue = batch() !== undefined;
    if (stopsQueue) stopping = true;
    try {
      if (submission) await submission.catch(() => undefined);
      if (cellPosts.size) await Promise.allSettled(cellPosts.values());
      await api("zeppelin.note.stopAll", { noteId: props.noteId });
      if (stopsQueue) checkpoint();
      void syncTick();
      void load();
    } catch (e) {
      reportError(e);
    } finally {
      stoppingAll = false;
      if (stopping) watcher?.cancel();
    }
  }

  function moreMenu(): MenuItem[] {
    const allCode = paragraphs().every(p => isHidden(p, "code"));
    const allResult = paragraphs().every(p => isHidden(p, "result"));
    const allCollapsed = paragraphs().every((p) => isCollapsed(p.config ?? undefined));
    return [
      { label: "Data Explorer", checked: explorer(), onClick: () => setExplorer(!explorer()) },
      { label: "Run History", checked: historyOpen(), onClick: () => setHistoryOpen(!historyOpen()) },
      { label: "Spark Activity", checked: activity(), onClick: () => setActivity(!activity()) },
      { label: "", separator: true },
      { label: allCode ? "Show All Code" : "Hide All Code", onClick: () => hideHere(ids(), "code", !allCode) },
      { label: allResult ? "Show All Output" : "Hide All Output", onClick: () => hideHere(ids(), "result", !allResult) },
      { label: allCollapsed ? "Expand All" : "Collapse All", onClick: () => collapseAll(!allCollapsed) },
      { label: "", separator: true },
      { label: "Cell Templates", checked: templates(), onClick: () => setTemplates(!templates()) },
      { label: "Copied Text", disabled: !clips().length, submenu: [
        ...clips().map(text => ({
          label: text.replace(/\s+/g, " ").slice(0, 64),
          onClick: () => copyOrReport(text),
        })),
        { label: "Clear Copied Text", onClick: () => setClips([]) },
      ] },
      { label: "Language Servers", submenu: intelligence.menu() },
      { label: "", separator: true },
      { label: "Open in Browser", onClick: () => void openLink(noteLink(props.conn, props.noteId)) },
      { label: "Copy Link", onClick: () => copyOrReport(sharedNoteLink(props.conn, props.noteId)) },
    ];
  }

  function isOpen(p: ZeppelinParagraph): boolean {
    return !isCollapsed(p.config ?? undefined) && !isHidden(p, "code");
  }

  function moveSelection(delta: number, focus: "editor" | "block" | "none") {
    const ps = paragraphs();
    if (ps.length === 0) return;
    const i = selectedIndex();
    const next = ps[Math.min(ps.length - 1, Math.max(0, (i === -1 ? 0 : i) + delta))];
    selectParagraph(next.id);
    if (focus === "editor" && isOpen(next)) void handles.get(next.id)?.focus(delta > 0 ? "start" : "end");
    else if (focus !== "none") blockEls.get(next.id)?.focus();
  }

  function leaveEditor(pid: string, direction: -1 | 1): boolean {
    const ps = paragraphs();
    let i = ps.findIndex((p) => p.id === pid) + direction;
    while (i >= 0 && i < ps.length && !isOpen(ps[i])) i += direction;
    const next = ps[i];
    if (!next) return false;
    mountCells.get(next.id)?.();
    setSelected(next.id);
    void handles.get(next.id)?.focus(direction > 0 ? "start" : "end");
    return true;
  }

  function focusBlock(pid: string) {
    setSelected(pid);
    blockEls.get(pid)?.focus();
  }

  function onKeyDown(e: KeyboardEvent) {
    // An editor that handled the key marks the event.
    if (e.defaultPrevented || isComposingKey(e)) return;
    if (e.altKey && e.shiftKey && e.code === "KeyU") {
      e.preventDefault();
      const current = location();
      const text = current && handles.get(current.id)?.text();
      const pos = current?.cursor ?? 0;
      setSymbol(text ? (text.slice(0, pos).match(/[\p{ID_Continue}$]+$/u)?.[0] ?? "") + (text.slice(pos).match(/^[\p{ID_Continue}$]+/u)?.[0] ?? "") : "");
      setNavigator("Usages");
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.code === "KeyF" || e.code === "KeyO")) {
      e.preventDefault();
      openNavigator(e.code === "KeyO" ? "Symbols" : "Find");
      return;
    }
    const target = e.target as HTMLElement;
    if (target.closest(".note-nav, .note-forms")) return;
    const pid = selected();
    const onCollapsed = target.classList.contains("pcollapsed-row");
    const onBlock = onCollapsed || target.classList.contains("pblock");
    const inEditor = target.closest(".cm-editor") !== null;
    const arrow = e.key === "ArrowUp" || e.key === "ArrowDown";
    const delta = e.key === "ArrowDown" ? 1 : -1;
    if (e.key === "Enter" && (e.shiftKey || (onBlock && (e.metaKey || e.ctrlKey)))) {
      e.preventDefault();
      if (pid) void runParagraph(pid);
      return;
    }
    if (e.code === "KeyB" && e.ctrlKey && e.altKey) {
      e.preventDefault();
      const i = selectedIndex();
      void addParagraph(i === -1 ? undefined : i + 1);
      return;
    }
    if (e.key.toLowerCase() === "m" && e.shiftKey && e.metaKey) {
      e.preventDefault();
      if (pid) void joinWithNext(pid);
      return;
    }
    if (e.altKey && e.metaKey && arrow) {
      e.preventDefault();
      if (pid) void moveParagraph(pid, delta);
      return;
    }
    if (e.altKey && !e.metaKey && arrow) {
      e.preventDefault();
      moveSelection(delta, inEditor ? "editor" : onBlock ? "block" : "none");
      return;
    }
    if (!onBlock || e.altKey || e.metaKey || e.ctrlKey) return;
    if (arrow) {
      e.preventDefault();
      moveSelection(delta, "block");
      return;
    }
    if (e.key === "Enter" && pid) {
      e.preventDefault();
      if (!onCollapsed) return void editCode(pid);
      const cell = byId().get(pid);
      if (cell) setCollapsed(cell, false);
      focusBlock(pid);
    }
  }

  // Polling reports the end of a run before the app reads its output and finish time.
  function awaitsOutput(p: ZeppelinParagraph): boolean {
    return isExecuting(p.status) || (!p.results && !p.dateFinished);
  }

  function blockState(p: ZeppelinParagraph): string {
    if (p.status === "ERROR") return "failed";
    return isExecuting(p.status) ? "running" : "";
  }

  function rulerMarks() {
    const ps = paragraphs();
    return ps.map((p, i) => ({
      pid: p.id,
      top: ((i + 0.5) / ps.length) * 100,
      cls: p.status === "ERROR" ? "error" : (p.status === "RUNNING" || p.status === "PENDING" ? "running" : ""),
    })).filter((m) => m.cls !== "");
  }

  const gapVisible = (i: number) => gapIndex() === i || (selectedIndex() + 1 === i);

  return (
    <div class="zeppelin-view" onKeyDown={onKeyDown}>
      <Show when={interrupted() && note()}><div class="note-nav-controls run-queue">
        A previous queue lost confirmation. Check the last submission before running again.
        <Show when={byId().has(interrupted()!)}>
          <button onClick={() => selectParagraph(interrupted()!)}>Review last submission</button>
        </Show>
        <button onClick={() => checkpoint()}>Dismiss queue warning</button>
      </div></Show>
      <Show when={templates()}><TemplatePanel close={() => setTemplates(false)} /></Show>
      <Show when={historyOpen()}>
        <RunHistory server={serverKey(props.conn)} runs={runs()} ids={ids()} label={id => { const p = byId().get(id); return p ? cellTitle(p) : ""; }} select={selectParagraph} close={() => setHistoryOpen(false)}
          keep={keepTimes()} toggle={toggleTimes} />
      </Show>
      <Show when={explorer() && note()}>{current =>
        <DataExplorer server={serverKey(props.conn)} note={current()} workspace={intelligence.workspace} resolve={resolver()} busy={inspecting() || running() || !!batch()} run={inspect} close={() => setExplorer(false)} />
      }</Show>
      <Show when={activity()}>
        <SparkActivity active={props.active !== false} noteId={props.noteId} ids={ids()} select={selectParagraph} close={() => setActivity(false)} />
      </Show>
      <Show when={batch() || checkedCells().length || (note() && savedSelection().length)}>
        <div class="note-nav-controls run-queue">
          <Show when={!batch() && savedSelection().length}>
            <button onClick={() => {
              if (!savedSelection().every(id => byId().has(id))) return reportInfo("A saved cell is missing. Choose a new selection.");
              setMarked(new Set(savedSelection()));
            }}>Restore selection ({savedSelection().length})</button>
            <button onClick={() => saveSelection([])}>Forget selection</button>
          </Show>
          <Show when={batch()} fallback={
            <Show when={checkedCells().length}>
              <button onClick={() => void runCells(checkedCells())}>Run selected ({checkedCells().length})</button>
              <button onClick={() => saveSelection(checkedCells().map(cell => cell.id))}>Save selection</button>
            </Show>
          }>{job => <>
            <span role="status">Queue {job().index + 1} / {job().total}</span>
            <button onClick={() => selectParagraph(job().id)}>Go to cell</button>
            <button onClick={() => {
              stopping = true;
              if (watcher) void cancelParagraph(job().id);
            }}>Stop queue</button>
          </>}</Show>
          <Show when={marked().size}>
            <button onClick={() => {
              setCopies(checkedCells().map(copyCell));
              reportInfo(`Copied ${counted(copies().length, "cell")}. Choose Paste Below in this notebook.`);
            }}>Copy selected</button>
            <button onClick={() => setMarked(new Set<string>())}>Clear selection</button>
          </Show>
        </div>
      </Show>
      <Show when={historyCell()} keyed>{pid =>
        <Show when={byId().get(pid)}>{cell =>
          <CellHistory note={props.tabKey} cell={cell()} enabled={setting(historyKey, false)}
            enable={enabled => setSetting(historyKey, enabled)}
            close={() => setHistoryCell(undefined)}
            restore={(title, text) => {
              if (dirtyIds().has(pid) || !drafts.restore(cell(), { title, text })) {
                return reportInfo("Save or resolve the current edits first.");
              }
              handles.get(pid)?.replace(text);
              patchParagraph({ id: pid, title, text });
              setHistoryCell(undefined);
              reveal(pid);
            }} />
        }</Show>
      }</Show>
      <Show when={navigator()} keyed>{mode =>
        <NotebookNavigator mode={mode} findRequests={findRequests()} connection={props.conn.id} defaultInterpreter={note()?.defaultInterpreterGroup}
          symbol={symbol()} handles={handles} recent={recent()} revision={revision()} paragraphs={paragraphs()}
          close={() => { setNavigator(undefined); const pid = selected(); if (pid) focusBlock(pid); }}
          navigate={async (hit, replacement, record) => {
            if (replacement !== undefined && drafts.reviews().has(hit.id)) {
              reportInfo("Resolve the draft before replacing text.");
              return false;
            }
            reveal(hit.id, record);
            const ok = await handles.get(hit.id)?.select(hit.from, hit.to, hit.text, replacement);
            if (!ok) reportInfo("The cell changed. Search again.");
            else if (replacement === undefined) setNavigator(undefined);
            return ok === true;
          }} />
      }</Show>
      <Show when={error()}>
        <div class="error-banner"><span class="msg">{error()}</span><button onClick={() => void load()}>Retry</button></div>
      </Show>
      <For each={missingDrafts()}>{draft =>
        <div class="error-banner draft-review">
          <details class="msg">
            <summary>Cell no longer in this note. Local draft: {draft.title || draft.id}</summary>
            <pre>{draft.text}</pre>
          </details>
          <button onClick={() => copyOrReport(draft.text)}>Copy draft</button>
          <button onClick={async () => {
            if (!await confirmDialog({ title: "Add this draft as a new cell?", confirmLabel: "Add cell" })) return;
            if (disposed || !missingDrafts().includes(draft)) return;
            if (await insertCells([{ title: draft.title, text: draft.text }])) {
              reportInfo("Cell added. Check it before discarding the local draft.");
            }
          }}>Restore as new cell</button>
          <button onClick={async () => {
            if (!await confirmDialog({ title: "Discard this local draft?", confirmLabel: "Discard", danger: true })) return;
            if (disposed || !missingDrafts().includes(draft)) return;
            drafts.discard(draft.id);
            refreshDrafts(n => n + 1);
          }}>Discard draft</button>
        </div>
      }</For>
      <For each={[...drafts.unconfirmed().keys()].filter(id => ids().includes(id) && !drafts.reviews().has(id))}>
        {pid => <div class="error-banner draft-review">
          <span class="msg save-reason">Cell {ids().indexOf(pid) + 1} is not saved. {drafts.unconfirmed().get(pid)}</span>
          <button onClick={() => selectParagraph(pid)}>Go to cell</button>
          <button onClick={() => { if (!pendingSaves.has(pid)) void flushParagraph(pid); }}>Retry save</button>
          <button onClick={() => void discardUnconfirmed(pid)}>Use server</button>
        </div>}
      </For>
      <For each={[...drafts.reviews().keys()].filter(id => ids().includes(id))}>
        {pid => <Show when={drafts.reviews().get(pid)}>{review => {
          let details!: HTMLDetailsElement;
          return <div class="error-banner draft-review">
            <details class="msg" ref={details}>
              <summary>Cell {ids().indexOf(pid) + 1}: {review().recovered ? "Recovered local draft" : "Server text changed"}. Compare before saving.</summary>
              <div class="draft-legend">- Server copy, + Local draft</div>
              <pre class="text-diff"><Show when={review().remote.title !== review().local.title}>
                <del>- Title: {review().remote.title}</del><ins>+ Title: {review().local.title}</ins>
              </Show>
              <TextDiff before={review().remote.text} after={review().local.text} /></pre>
            </details>
            <button onClick={() => selectParagraph(pid)}>Go to cell</button>
            <Show when={review().base}><button onClick={() => void prepareMerge(pid, () => { details.open = true; }).catch(reportError)}>Combine edits</button></Show>
            <button onClick={() => resolveDraft(pid, false)}>Use server</button>
            <button onClick={() => resolveDraft(pid, true)}>Save local</button>
          </div>;
        }}</Show>}
      </For>
      <Show when={note()} fallback={<Show when={!error()}><div class="nothing">Loading note…</div></Show>}>
        {(n) => (
          <div class="pg-scroll" ref={el => { scrollEl = el; widthObserver?.observe(el); }}>
            <div class="pblocks">
              <Show when={visibleForms(noteCell()).length}>
                <div class="note-forms" role="group" aria-labelledby={noteFormsLabel} onFocusOut={() => void saveNoteForms()}>
                  <span id={noteFormsLabel}>Values for all cells</span>
                  <CellForms cell={noteCell()} passwords={notePasswords()} value={name => forms.value(noteCell(), name)}
                    edit={(name, value) => forms.edit(noteCell(), name, value)}
                    disabled={!hasLive()} run={() => void saveNoteForms()} />
                  <span role="status">{hasLive() === false ? NOTE_FORMS_NEED_LIVE : ""}</span>
                  <Show when={hasLive() === false && forms.isChanged(noteCell())}>
                    {/* A click must not move the focus, because a field without focus starts a save. */}
                    <button onMouseDown={(e) => e.preventDefault()} onClick={discardNoteForms}>Discard changes</button>
                  </Show>
                </div>
              </Show>
              <For each={ids()}>
                {(pid, i) => {
                  const initial = ids().length >= RECYCLE_THRESHOLD ? 1 : INITIAL_CELLS;
                  const [mounted, setMounted] = createSignal(!observer || i() < initial || pid === pendingFocus);
                  let height: string | undefined;
                  let interacted = false;
                  const mount = () => setMounted(true);
                  mountCells.set(pid, mount);
                  onCleanup(() => { mountCells.delete(pid); blockEls.delete(pid); });
                  const [previewColumns, setPreviewColumns] = createSignal<number>();
                  const columns = createMemo(() => previewColumns() ?? columnWidth(byId().get(pid)?.config));
                  const shownColumns = () => narrow() ? FULL_WIDTH_COLUMNS : columns();
                  const beside = () => shownColumns() < FULL_WIDTH_COLUMNS;
                  let wrapper!: HTMLDivElement;
                  const widthHandle = () => <Show when={!narrow()}>
                    <ResizeHandle orientation="vertical" label={`Width of cell ${i() + 1}`}
                      value={columns()} min={1} max={FULL_WIDTH_COLUMNS} step={1}
                      measure={() => ({ value: columns(), pxPerUnit: wrapper.getBoundingClientRect().width / columns() })}
                      preview={setPreviewColumns} save={value => setColumns(pid, value)} />
                  </Show>;
                  return <div class="pcell" classList={{ beside: beside() }} ref={wrapper}
                    style={{ width: `${shownColumns() / FULL_WIDTH_COLUMNS * PERCENT_MAX}%` }}>
                  <Show when={mounted()} fallback={
                    <div data-cell={pid} class="cell-placeholder" style={{ height }} ref={el => {
                      observer?.observe(el);
                      onCleanup(() => observer?.unobserve(el));
                    }} />
                  }>{_visible => {
                  const editor = intelligence.editor(pid);
                  let resultHeight = 0;
                  const p = createMemo<ZeppelinParagraph>(last => byId().get(pid) ?? last, byId().get(pid)!);
                  // The server reports the progress of one cell at a time.
                  const progress = createMemo<number>(last => {
                    if (p().status !== "RUNNING") return 0;
                    const reported = runProgress();
                    return reported?.id === pid ? reported.percent : last;
                  }, 0);
                  // Another client can disable a cell that runs. Its button must still cancel the run.
                  const runBlocked = () => isDisabled(p()) && !isExecuting(p().status);
                  const openCellMenu = (e: MouseEvent) => {
                    const el = e.target as HTMLElement;
                    if (el.closest(".cm-editor") || window.getSelection()?.toString()) return;
                    setSelected(pid);
                    openContextMenu(e, paragraphItems(p()));
                  };
                  const runInfo = () => <RunInfo cell={p()} server={serverKey(props.conn)} elapsed={elapsedTime(pid)}
                    interpreter={resolveInterpreter(p().text ?? "", defaultGroup(), groups())}
                    busy={menuLoading() === pid && !groups()} locked={interpreterLocked(p())} chooseInterpreter={button => void openInterpreterMenu(pid, button)} />;
                  return (
                  <>
                    <div class={`pg-gap ${gapVisible(i()) ? "visible" : ""}`}
                      onMouseEnter={() => setGapIndex(i())}
                      onMouseLeave={() => setGapIndex(null)}
                    >
                      <Show when={gapVisible(i())}>
                        <div class="pg-pill">
                          <button onClick={() => void addParagraph(i())}>+ Insert cell <span class="kbd">⌃⌥B</span></button>
                          <Show when={i() > 0}>
                            <button
                              onClick={() => void joinWithNext(n().paragraphs[i() - 1].id)}
                            >Join cells <span class="kbd">⇧⌘M</span></button>
                          </Show>
                        </div>
                      </Show>
                    </div>
                    <Show
                      when={!isCollapsed(p().config ?? undefined)}
                      fallback={
                        <div class={`pcollapsed-row ${selected() === p().id ? "selected" : ""} ${blockState(p())} ${dropMark(i())}`} tabindex="-1"
                          onContextMenu={openCellMenu}
                          role="group" aria-label={`Collapsed cell ${i() + 1}: ${cellTitle(p())}`} ref={el => {
                          blockEls.set(pid, el);
                          onCleanup(() => blockEls.delete(pid));
                        }}>
                          <div class="gcell">
                            <button
                              class="pg-chevron"
                              title="Expand"
                              aria-label={`Expand cell ${i() + 1}`}
                              onClick={() => { setSelected(p().id); setCollapsed(p(), false); }}
                            ><ChevronRight size={12} /></button>
                          </div>
                          <div
                            class="pg-collapsed"
                            onClick={() => { setSelected(p().id); setCollapsed(p(), false); }}
                          >
                            <StateIcon cell={p()} />
                            <span class="pg-preview">{cellTitle(p())}</span>
                            {runInfo()}
                          </div>
                          {widthHandle()}
                        </div>
                      }
                    >
                      <div
                        class={`pblock ${selected() === p().id ? "selected" : ""} ${blockState(p())} ${dropMark(i())}`}
                        ref={el => {
                          blockEls.set(pid, el);
                          observer?.observe(el);
                          recycle.set(el, measured => {
                            if (interacted || selected() === pid || ids().length < RECYCLE_THRESHOLD || drafts.has(pid) ||
                              rev(pid) || isExecuting(p().status) || el.contains(document.activeElement) ||
                              p().results?.msg?.some(m => m.type !== "TEXT")) return;
                            height = `calc(${measured}px + var(--s-6))`;
                            setMounted(false);
                          });
                          onCleanup(() => {
                            observer?.unobserve(el);
                            recycle.delete(el);
                            blockEls.delete(pid);
                          });
                        }}
                        onFocusIn={() => { interacted = true; }}
                        onPointerDown={() => { interacted = true; }}
                        tabindex="-1"
                        onClick={() => setSelected(p().id)}
                        onContextMenu={openCellMenu}
                      >
                        <div class="pbody">
                          <div class="ptitle-row">
                            <div class="gcell">
                              <button
                                class="pg-chevron"
                                title="Collapse"
                                onClick={(e) => { e.stopPropagation(); setCollapsed(p(), true); }}
                              ><ChevronDown size={12} /></button>
                            </div>
                            <input
                              class="para-title"
                              value={p().title ?? ""}
                              placeholder="Add title"
                              onInput={(e) => editTitle(pid, e.currentTarget.value)}
                              onBlur={() => void flushTitle(pid)}
                              onFocus={() => setSelected(pid)}
                              onClick={(e) => { e.stopPropagation(); setSelected(pid); }}
                            />
                            {runInfo()}
                            <div class="para-head-row" classList={{ "has-checked": marked().has(pid) }}>
                              <CellGrip cellId={pid} layout={cellLayout} showTarget={setDropIndex}
                                move={delta => void moveParagraph(pid, delta)} />
                              <input type="checkbox" aria-label={`Select cell ${i() + 1} for execution`}
                                checked={marked().has(pid)} onChange={e => {
                                  const next = new Set(marked());
                                  if (e.currentTarget.checked) next.add(pid);
                                  else next.delete(pid);
                                  setMarked(next);
                                }} />
                              <button
                                class="icon-btn para-menu-btn"
                                title="Cell actions"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                                  setParaMenu({ x: r.left, y: r.bottom + 2, pid: p().id });
                                }}
                              ><Ellipsis size={13} /></button>
                            </div>
                          </div>
                          <div class="pcode-row">
                            <div class={`pgutter ${glyph(p())}`}>
                              <div class="pg-line1">
                              <button
                                class="pg-glyph"
                                title={runBlocked() ? "This cell is disabled" : isExecuting(p().status) ? "Cancel" : "Run cell"}
                                disabled={runBlocked()}
                                aria-label={`${isExecuting(p().status) ? "Cancel" : "Run"} cell ${i() + 1}`}
                                onClick={(e) => { e.stopPropagation(); toggleRun(p()); }}
                              >
                                <Show when={glyph(p()) === "finished"}><Check size={14} class="i-state" /><Play size={14} class="i-hover" /></Show>
                                <Show when={glyph(p()) === "error"}><X size={14} class="i-state" /><Play size={14} class="i-hover" /></Show>
                                <Show when={glyph(p()) === "running"}><LoaderCircle size={14} class="spin i-state" /><Square size={14} class="i-hover" /></Show>
                                <Show when={glyph(p()) === "pending"}><Clock size={14} /></Show>
                                <Show when={glyph(p()) === "ready"}><Play size={14} /></Show>
                              </button>
                              </div>
                            </div>
                            <div class="pcode">
                              <Show when={p().status === "RUNNING"}>
                                <CellProgress label={`Progress of cell ${i() + 1}`} percent={progress()} />
                              </Show>
                              <Show when={!isHidden(p(), "code")}>
                                <CodeEditor
                                  value={p().text ?? ""}
                                  interpreter={editor.interpreter()}
                                  resolve={text => resolver()(text)}
                                  extensions={editor.extensions()}
                                  onEdit={(text, original) => { interacted = true; drafts.edit(p(), { text }, original); refreshNavigator(); }}
                                  onDiagnostics={refreshNavigator}
                                  onCopySelection={rememberCopy}
                                  wrap={wrap()}
                                  onSave={(text) => editText(pid, text)}
                                  handleRef={(handle) => registerEditor(pid, handle)}
                                  onRun={() => void runParagraph(pid)}
                                  onFocus={() => {
                                    setSelected(pid);
                                    setRecent(prev => [pid, ...prev.filter(id => id !== pid)].slice(0, 20));
                                    editor.focus();
                                  }}
                                  onEscape={() => focusBlock(pid)}
                                  onLeave={(direction) => leaveEditor(pid, direction)}
                                />
                              </Show>
                              <Show when={isEmptyCell(p())}>
                                <button class="show-code" onClick={() => void editCode(pid)}>Show code</button>
                              </Show>
                              <CellForms cell={p()} passwords={passwords().get(pid)} value={name => forms.value(p(), name)}
                                edit={(name, value) => forms.edit(p(), name, value)}
                                disabled={interpreterLocked(p())} run={() => void runParagraph(pid)}
                                onFocus={() => setSelected(pid)} />
                              <Show when={!isHidden(p(), "result") && (p().results?.msg?.length ?? 0) > 0} fallback={
                                <Show when={!isHidden(p(), "result") && awaitsOutput(p()) && resultHeight}>
                                  <div class="result-pending" style={{ "min-height": `${resultHeight}px` }}
                                    ref={() => onCleanup(() => { resultHeight = 0; })} />
                                </Show>
                              }>
                                {/* The cleanup runs before the old output leaves the page, so its height is still correct. */}
                                <div onDblClick={() => { if (isHidden(p(), "code")) void editCode(pid); }} ref={el => onCleanup(() => {
                                  resultHeight = untrack(() => isExecuting(p().status)) ? el.offsetHeight : 0;
                                })}>
                                  <ResultView results={p().results} noteKey={props.tabKey} paragraphId={p().id}
                                    config={p().config}
                                    setHeight={(index, height, type) => changeConfig([pid], config => withOutputHeight(config, index, height, type))}
                                    setChart={(index, chart) => changeConfig([pid], config => withSavedChart(config, index, chart), true)}
                                    source={p().text ?? ""} select={async (from, to, source) => {
                                      reveal(pid);
                                      if (!await handles.get(pid)?.select(from, to, source)) reportInfo("The code changed. Run the cell again.");
                                    }} />
                                </div>
                              </Show>
                            </div>
                          </div>
                        </div>
                        {widthHandle()}
                      </div>
                    </Show>
                  </>
                );
                }}</Show>
                  </div>;
                }}
              </For>
              <div class={`pg-gap ${gapVisible(n().paragraphs.length) ? "visible" : ""}`}
                onMouseEnter={() => setGapIndex(n().paragraphs.length)}
                onMouseLeave={() => setGapIndex(null)}
              >
                <Show when={gapVisible(n().paragraphs.length)}>
                  <div class="pg-pill">
                    <button onClick={() => void addParagraph()}>+ Insert cell <span class="kbd">⌃⌥B</span></button>
                  </div>
                </Show>
              </div>
            </div>
            <Show when={rulerMarks().length > 0}>
              <div class="pg-ruler">
                <For each={rulerMarks()}>
                  {(m) => (
                    <div
                      class={`pg-mark ${m.cls}`}
                      style={{ top: `${m.top}%` }}
                      onClick={() => selectParagraph(m.pid)}
                    />
                  )}
                </For>
              </div>
            </Show>
          </div>
        )}
      </Show>
      <Show when={moreAt()}>
        {(m) => <PopupMenu x={m().x} y={m().y} items={moreMenu()} onClose={() => setMoreAt(null)} />}
      </Show>
      <Show when={paraMenu()}>
        {(m) => {
          const p = paragraphs().find((x) => x.id === m().pid);
          if (!p) return null;
          return (
            <PopupMenu
              x={m().x} y={m().y}
              items={paragraphItems(p)}
              onClose={() => setParaMenu(null)}
            />
          );
        }}
      </Show>
      <Show when={interpreterMenu()}>
        {(m) => <PopupMenu x={m().x} y={m().y} items={m().items} onClose={() => setInterpreterMenu(null)} />}
      </Show>
      <Show when={settingsOpen()}>
        <ZeppelinSettingsDialog
          conn={props.conn}
          note={note()}
          noteId={props.noteId}
          groups={groups()}
          onClose={() => { setSettingsOpen(false); refreshGroups(); }}
        />
      </Show>
    </div>
  );
}
