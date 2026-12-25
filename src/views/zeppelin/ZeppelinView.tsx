import { createEffect, createMemo, createSignal, createUniqueId, For, lazy, on, onCleanup, onMount, Show, untrack } from "solid-js";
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
import { getCurrentWindow } from "@tauri-apps/api/window";
import { callSidecar } from "../../sidecar";
import { connExtras } from "../../connections/params";
import { cachedQuery, queryClient } from "../spark/query";
import type { Connection } from "../../connections/types";
import type {
  ZeppelinNote, ZeppelinNoteJobs, ZeppelinParagraph, ZeppelinParagraphConfig,
} from "../../zeppelin/types";
import { cellTitle, columnWidth, FULL_WIDTH_COLUMNS, is404, isCollapsed, isExecuting, isTerminal, joinParagraphText, reconcileNote, splitParagraph, withOutputHeight } from "../../zeppelin/helpers";
import { notebookIntelligence } from "../../zeppelin/intelligence";
import { learnOffsets, serverKey } from "../../zeppelin/serverClock";
import { withSavedChart } from "../../zeppelin/savedChart";
import { announceChange } from "../../zeppelin/noteCommands";
import { noteLink, sharedNoteLink } from "../../zeppelin/noteList";
import { invalidateIndex } from "../../zeppelin/indexEvents";
import { isComposingKey } from "../../composition";
import CodeEditor, { type EditorHandle } from "../../components/CodeEditor";
import { formEdits, passwordNames, visibleForms } from "../../zeppelin/forms";
import { restartInterpreter } from "../../zeppelin/restart";
import { applyLiveEvent, openLiveSession, type LiveEvent, type LiveSession } from "../../zeppelin/live";
import {
  codeStart, fullInterpreterName, hasInterpreter, interpreterChange,
  noteDefaultName, resolveInterpreter, usesNoteDefault, withInterpreter,
  type InterpreterGroup,
} from "../../zeppelin/interpreters";
import TextDiff from "../../components/TextDiff";
import PopupMenu, { type MenuItem } from "../../components/PopupMenu";
import { copyOrReport } from "../../clipboard";
import { openContextMenu } from "../../contextmenu";
import ResultView from "./ResultView";
import { createCellConfigs } from "./cellConfigs";
import { createCellEdits, type RevSnapshot } from "./cellEdits";
import { cellLocations } from "./cellLocations";
import { createCellRuns } from "./cellRuns";
import { LIVE_CLOSED } from "./messages";
import type { Notebook } from "./notebook";
import { createNoteForms } from "./noteForms";
import { createNoteInterpreters } from "./noteInterpreters";
import { createRunTimes } from "./runTimes";
import CellForms from "./CellForms";
import CellGrip, { type CellLayout } from "./CellGrip";
import ResizeHandle from "./ResizeHandle";
import { CellProgress, glyph, isDisabled, RunInfo, StateIcon } from "./CellStatus";
import { registerBreadcrumb, registerHeaderActions, registerTabStatus, unregisterHeaderChrome } from "../../breadcrumb";
import { onFindRequest } from "../../find";
import { onRefreshRequest } from "../../refresh";
import { counted } from "../../format";
import { reportError, reportInfo } from "../../status";
import { activateTab, onAppSelection, setSetting, setTabTitle, setting } from "../../store";
import { confirmDialog } from "../../dialogs";

const PERCENT_MAX = 100;
const JOIN_REFUSED = "Cannot join cells that use different interpreters.";
const WAIT_FOR_RUN = "Wait for the current run to finish before you change the default interpreter.";
const WAIT_FOR_DEFAULT = "Wait for the current change of the default interpreter to finish.";
const NOTE_FORMS_NEED_LIVE = "The app needs the live connection to change these values.";
const INDEX_CHANGES = /^zeppelin\.paragraph\.(add|update|move|delete)$/;
const NOTE_CHANGES = /^zeppelin\.(paragraph\.(add|update|move|delete|config)|live\.(defaultInterpreter|noteParams))$/;
const INITIAL_CELLS = 12;
const LAYOUT_SETTLE_MS = 1500;
const NOTE_GONE = "This note is not on the server now.";
const LAST_COPY_NOTE = " The cells show the last copy, and the app keeps your unsaved text.";
type HiddenPart = "code" | "result";
const HIDE_SETTINGS = { code: "editorHide", result: "tableHide" } as const;
const COPY_LIMIT = 10;

interface CellCopy { title: string; text: string; config?: ZeppelinParagraphConfig }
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

interface InterpreterMenu {
  x: number;
  y: number;
  items: MenuItem[];
}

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
  // The cells do not exist yet here, so the members read them later.
  const notebook: Notebook = {
    noteId: props.noteId, tabKey: props.tabKey, connectionId: props.conn.id,
    api, note, setNote,
    cells: () => paragraphs(), ids: () => ids(), cell: pid => byId().get(pid), editor: pid => handles.get(pid),
    patchCell: patchParagraph, select: selectParagraph, reload: load,
    session: () => live, isDisposed: () => disposed,
    readRevision: () => liveRevision, dropOlderReads: () => { liveRevision++; },
    handleError: handleParagraphError,
  };
  const interpreters = createNoteInterpreters(notebook);
  const { groups, defaultGroup, resolver } = interpreters;
  const [menuLoading, setMenuLoading] = createSignal<string>();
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
  const [readFromServer, setReadFromServer] = createSignal(false);
  let fetched = false;
  const removed404 = new Set<string>();
  const forms = formEdits();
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
  const [copies, setCopies] = createSignal<CellCopy[]>([]);
  const [dropIndex, setDropIndex] = createSignal<number>();
  let inserting = false;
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
  const handles = new Map<string, EditorHandle>();
  const historyKey = `zeppelin.history:${props.tabKey}`;
  const [historyCell, setHistoryCell] = createSignal<string>();
  const [navigator, setNavigator] = createSignal<Mode>();
  const [symbol, setSymbol] = createSignal("");
  const locations = cellLocations({
    selected, editor: id => handles.get(id), exists: id => byId().has(id), show: id => reveal(id, false),
  });
  const [recent, setRecent] = createSignal<string[]>([]);
  const [revision, setRevision] = createSignal(0);
  function refreshNavigator() {
    setRevision(n => n + 1);
  }
  function reveal(id: string, record = true) {
    const p = paragraphs().find(cell => cell.id === id);
    if (!p) return;
    if (record) locations.remember();
    if (isCollapsed(p.config ?? undefined)) setCollapsed(p, false);
    showCode(id);
    selectParagraph(id);
  }
  const intelligence = notebookIntelligence(props.tabKey, note, () => live, (pid, text) => edits.editText(pid, text), async (id) => {
    reveal(id);
    await handles.get(id)?.focus("start");
  }, resolver, () => interpreters.isChecking() || !readFromServer() ? undefined : defaultGroup());
  let pendingFocus: string | null = null;

  // The read of the note can start at once, and it uses the edits.
  const edits = createCellEdits(notebook, historyKey);
  const { drafts } = edits;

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

  const noteQuery = cachedQuery<{ d: ZeppelinNote; snap: RevSnapshot; revision: number }>(
    () => noteKey,
    async () => {
      const snap = edits.snapshot();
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
      if (live) untrack(edits.verifyReviews);
      return;
    }
    const next = untrack(() => n ? edits.applyRead(d.paragraphs, res.snap) : d.paragraphs.map(drafts.recover));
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
    observer?.disconnect();
    widthObserver?.disconnect();
    window.removeEventListener("pagehide", drafts.flush);
    window.removeEventListener("central-data:flush-drafts", drafts.flush);
    document.removeEventListener("visibilitychange", drafts.flush);
    drafts.flush();
    live?.close();
    setLive(null);
    offRefresh();
    clearInterval(syncTimer);
    unregisterHeaderChrome(props.tabKey);
  });

  const configs = createCellConfigs(notebook);
  const paragraphs = configs.cells;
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
  const noteCode = createMemo(() => paragraphs()
    .flatMap(p => [p.text ?? "", drafts.reviews().get(p.id)?.remote.text ?? ""]).join("\n"));
  const noteFormsLabel = createUniqueId();
  const checkedCells = createMemo(() => marked().size ? paragraphs().filter(p => marked().has(p.id)) : []);
  const ids = createMemo(() => paragraphs().map(p => p.id), [] as string[], {
    equals: (a, b) => a.length === b.length && a.every((id, i) => id === b[i]),
  });
  const selectedIndex = createMemo(() => ids().indexOf(selected() ?? ""));
  const loaded = createMemo(() => !!note());
  const [draftRevision, refreshDrafts] = createSignal(0);
  const [deleting, setDeleting] = createSignal<ReadonlySet<string>>(new Set());
  const missingDrafts = createMemo(() => {
    draftRevision();
    return loaded() ? drafts.missing(ids()).filter(draft => !deleting().has(draft.id)) : [];
  });
  const firstErrorIndex = createMemo(() => paragraphs().findIndex((p) => p.status === "ERROR"));
  const noteForms = createNoteForms(notebook, { code: noteCode, edits: forms, runningCount: () => runs.runningCount() });
  const runs = createCellRuns(notebook, {
    conn: () => props.conn, isVisible: () => props.active !== false, edits, configs, interpreters, noteForms, forms,
    resync: () => void resyncNote(), sync: () => void syncTick(),
  });

  const isNoteGone = (e: unknown) => is404(e) && /No such note/i.test(String(e));

  function showNoteGone() {
    untrack(runs.endAll);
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
      const snap = edits.snapshot();
      const revision = liveRevision;
      const fresh = await api<ZeppelinNote>("zeppelin.note.get", { noteId: props.noteId });
      if (disposed || fresh.id !== props.noteId || !note()) return;
      setError(null);
      if (revision !== liveRevision) return;
      setNote({ ...fresh, paragraphs: edits.applyRead(fresh.paragraphs, snap) });
      setReadFromServer(true);
      snapshotTaken();
    } catch (e) {
      // The next sync tick retries after a different error.
      if (isNoteGone(e)) showNoteGone();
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
      const session = await openLiveSession(api, props.noteId, onLiveEvent);
      if (disposed) {
        session?.close();
        return;
      }
      setLive(session);
      runs.forgetOwnRuns();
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
          runs.observeNote(event.data.note.paragraphs);
          applyServerNote(event.data.note, edits.dirtyIds());
          snapshotTaken();
          setError(null);
          if (!selected()) setSelected(event.data.note.paragraphs[0]?.id ?? null);
          runs.confirmRunning();
        }
        return;
      case "NOTE_MISSING":
        // The list depends on the permissions of the user, so the read of the note decides.
        void resyncNote();
        return;
      case "NOTE_RUNNING_STATUS":
        liveRevision++;
        runs.observeServerStatus(event.data.status);
        runs.notifyWhenRunEnds();
        return;
      case "PROGRESS":
        runs.setProgress({ id: event.data.id, percent: event.data.progress });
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
      return noteForms.takeChange({ noteParams: params, noteForms: changed });
    }
    liveRevision++;
    if (event.op === "PARAGRAPH") {
      const paragraph = edits.receiveLive(event.data.paragraph);
      event = { ...event, data: { paragraph } };
      runs.observeCell(paragraph);
    }
    if (event.op === "PARAGRAPH_REMOVED") runs.observeRemoval(event.data.id);
    if (event.op === "PARAGRAPH_ADDED") {
      const [paragraph] = edits.recoverAdded([event.data.paragraph]);
      event = { ...event, data: { ...event.data, paragraph } };
    }
    const dirty = edits.dirtyIds();
    setNote({ ...n, paragraphs: applyLiveEvent(n.paragraphs, event, (id) => dirty.has(id)) });
    runs.notifyWhenRunEnds();
  }

  function applyServerNote(server: ZeppelinNote, keep: ReadonlySet<string>) {
    const cells = server.paragraphs.map(edits.receiveLive);
    setNote({ ...server, paragraphs: reconcileNote(paragraphs(), edits.recoverAdded(cells), keep) });
    setReadFromServer(true);
  }

  async function syncTick() {
    // The live connection brings the same data without a request.
    if (disposed || live || syncInFlight) return;
    // A run that can end with a notification is polled also when the user looks at something else.
    if (!runs.awaitsNotification()) {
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
      if (!disposed && revision === liveRevision && !live) runs.applyJobs(jobs);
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

  const runTimes = createRunTimes({
    tabKey: props.tabKey, cells: paragraphs, loaded, readFromServer, isVisible: () => props.active !== false,
  });

  function errorParagraphId(): string | undefined {
    if (runs.running()) return undefined;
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
        <button class="icon-btn run-all" title="Run all" onClick={() => void runs.runAll()}><FastForward /></button>
        <button class="icon-btn" title="Stop all" onClick={() => void runs.stopAll()}><Square /></button>
        <span class="header-sep" />
        <button class="icon-btn" title="Previous code location" disabled={!locations.canGoBack()} onClick={() => locations.travel(true)}><ArrowLeft /></button>
        <button class="icon-btn" title="Next code location" disabled={!locations.canGoForward()} onClick={() => locations.travel(false)}><ArrowRight /></button>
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

  async function addParagraph(index?: number) {
    await insertCells([{ text: "", title: "" }], index);
  }

  async function inspect(text: string) {
    if (inspecting() || inserting || runs.isBusy()) {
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
      if (byId().get(id)?.text !== text || edits.dirtyIds().has(id) || runs.running() || runs.queue()) {
        throw new Error("The notebook changed. Check the inspection cell before running.");
      }
      selectParagraph(id);
      await runs.run(id);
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
    if (!cell || cursor === undefined || isExecuting(cell.status) || runs.queue()) return;
    const original = copyCell(cell).text;
    const parts = splitParagraph(original, cursor);
    if (!parts) return reportInfo("Place the cursor between two non-empty parts of the code.");
    if (!await edits.flush(pid) || disposed || edits.dirtyIds().has(pid) || byId().get(pid)?.text !== original) return;
    // Insert first. A failed insert must never cut code from the original cell.
    if (!await insertCells([{ title: "", text: parts.second, config: copyConfig(cell) }], ids().indexOf(pid) + 1)) return;
    if (disposed || edits.dirtyIds().has(pid) || byId().get(pid)?.text !== original || isExecuting(byId().get(pid)?.status)) {
      return reportInfo("The original changed during the split. Both copies were kept.");
    }
    handles.get(pid)?.replace(parts.first);
    await edits.editText(pid, parts.first);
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
    const saved = await Promise.all([edits.flush(ps[i].id), edits.flush(ps[i + 1].id)]);
    if (disposed || !saved.every(Boolean)) return;
    const a = byId().get(pid);
    const b = byId().get(ps[i + 1].id);
    if (!a || !b || ids()[ids().indexOf(pid) + 1] !== b.id) return;
    const pending = edits.dirtyIds();
    if (pending.has(a.id) || pending.has(b.id) || isExecuting(a.status) || isExecuting(b.status)) {
      return reportInfo("Wait for both cells to finish saving and running before joining.");
    }
    const merged = joinParagraphText(a.text ?? "", b.text ?? "", note()?.defaultInterpreterGroup);
    if (merged === null) return reportInfo(JOIN_REFUSED);
    const joinedRev = edits.rev(a.id) + 1;
    const secondRev = edits.rev(b.id);
    const unchanged = (cell: ZeppelinParagraph | undefined, expected: ZeppelinParagraph) =>
      cell?.id === expected.id && (cell.text ?? "") === (expected.text ?? "") &&
      (cell.title ?? "") === (expected.title ?? "") && !isExecuting(cell.status);
    const joined = { ...a, text: merged };
    const canDelete = () => {
      const dirty = edits.dirtyIds();
      return !disposed && ids()[ids().indexOf(pid) + 1] === b.id &&
        !dirty.has(pid) && !dirty.has(b.id) && edits.rev(pid) === joinedRev && edits.rev(b.id) === secondRev &&
        unchanged(byId().get(pid), joined) && unchanged(byId().get(b.id), b);
    };
    const stopped = "The join stopped. Check both cells. The app did not delete the second cell.";
    try {
      handles.get(a.id)?.replace(merged);
      await edits.editText(a.id, merged);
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

  const collapse = (collapsed: boolean) =>
    (config: ZeppelinParagraphConfig) => ({ ...config, editorHide: collapsed, tableHide: collapsed });

  function setCollapsed(p: ZeppelinParagraph, collapsed: boolean) {
    configs.change([p.id], collapse(collapsed));
  }

  function setEnabled(pid: string, enabled: boolean) {
    configs.change([pid], config => ({ ...config, enabled }));
  }

  function setColumns(pid: string, columns: number) {
    if (columnWidth(byId().get(pid)?.config) === columns) return;
    configs.change([pid], config => ({ ...config, colWidth: columns }));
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
    configs.change([p.id], config => ({ ...config, [setting]: hide }));
  }

  function collapseAll(collapsed: boolean) {
    configs.change(ids(), collapse(collapsed));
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
      { label: "Run Above", disabled: isFirst, onClick: atCell(index => runs.runCells(paragraphs().slice(0, index))) },
      { label: "Run Through This Cell", onClick: atCell(index => runs.runCells(paragraphs().slice(0, index + 1))) },
      { label: "Run Below", disabled: isLast, onClick: atCell(index => runs.runCells(paragraphs().slice(index + 1))) },
      { label: "Restart Interpreter…", onClick: () => void restartCellInterpreter(p.id) },
      { label: "", separator: true },
      { label: "Duplicate Cell", onClick: atCell(index => insertCells([copyCell(p)], index + 1)) },
      { label: "Split at Cursor", disabled: handles.get(p.id)?.cursor() === undefined || isExecuting(p.status) || !!runs.queue(),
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

  async function settleDefault(pid: string) {
    const p = byId().get(pid);
    if (disposed || !p || !defaultGroup() || !usesNoteDefault(copyCell(p).text)) return;
    await interpreters.settle();
  }

  async function restartCellInterpreter(pid: string) {
    try {
      const available = await interpreters.knownGroups();
      await settleDefault(pid);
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

  function defaultChangeBlock(): string | undefined {
    if (!live) return LIVE_CLOSED;
    if (runs.isBusy()) return WAIT_FOR_RUN;
    return interpreters.isChanging() ? WAIT_FOR_DEFAULT : undefined;
  }

  async function openInterpreterMenu(pid: string, button: HTMLElement) {
    setSelected(pid);
    if (menuLoading() === pid) return;
    const { left, bottom } = button.getBoundingClientRect();
    setMenuLoading(pid);
    // The menu does not wait for this read.
    const read = defaultGroup() ? interpreters.updateDefault() : undefined;
    try {
      const available = await interpreters.knownGroups();
      const p = byId().get(pid);
      if (disposed || !p || menuLoading() !== pid || runs.isLocked(p)) return;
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
    if (runs.isLocked(p)) return reportInfo("Wait for the cell to finish before you change its interpreter.");
    const { text } = copyCell(p);
    const name = choice ?? noteDefaultName(text, defaultGroup() ?? "");
    const next = withInterpreter(text, name);
    if (next === text) return;
    const editor = handles.get(pid);
    if (!editor) return edits.editText(pid, next);
    const { to, insert } = interpreterChange(text, name);
    const cursor = Math.max(codeStart(next), (editor.cursor() ?? 0) - to + insert.length);
    if (!await editor.select(0, to, text, insert)) return reportInfo("The cell changed. Choose the interpreter again.");
    await editor.select(cursor, cursor, next);
    await editor.flush();
  }

  function changeDefaultInterpreter(group: string) {
    const blocked = defaultChangeBlock();
    if (!live || blocked) return reportInfo(blocked ?? LIVE_CLOSED);
    interpreters.changeDefault(live, group);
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
    edits.dropTitleTimer(pid);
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
      const current = locations.current();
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
      if (pid) void runs.run(pid);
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
      <Show when={runs.interrupted() && note()}><div class="note-nav-controls run-queue">
        A previous queue lost confirmation. Check the last submission before running again.
        <Show when={byId().has(runs.interrupted()!)}>
          <button onClick={() => selectParagraph(runs.interrupted()!)}>Review last submission</button>
        </Show>
        <button onClick={runs.forgetInterrupted}>Dismiss queue warning</button>
      </div></Show>
      <Show when={templates()}><TemplatePanel close={() => setTemplates(false)} /></Show>
      <Show when={historyOpen()}>
        <RunHistory server={serverKey(props.conn)} runs={runTimes.runs()} ids={ids()} label={id => { const p = byId().get(id); return p ? cellTitle(p) : ""; }} select={selectParagraph} close={() => setHistoryOpen(false)}
          keep={runTimes.keep()} toggle={runTimes.toggleKeep} />
      </Show>
      <Show when={explorer() && note()}>{current =>
        <DataExplorer server={serverKey(props.conn)} note={current()} workspace={intelligence.workspace} resolve={resolver()} busy={inspecting() || runs.running() || !!runs.queue()} run={inspect} close={() => setExplorer(false)} />
      }</Show>
      <Show when={activity()}>
        <SparkActivity active={props.active !== false} noteId={props.noteId} ids={ids()} select={selectParagraph} close={() => setActivity(false)} />
      </Show>
      <Show when={runs.queue() || checkedCells().length || (note() && savedSelection().length)}>
        <div class="note-nav-controls run-queue">
          <Show when={!runs.queue() && savedSelection().length}>
            <button onClick={() => {
              if (!savedSelection().every(id => byId().has(id))) return reportInfo("A saved cell is missing. Choose a new selection.");
              setMarked(new Set(savedSelection()));
            }}>Restore selection ({savedSelection().length})</button>
            <button onClick={() => saveSelection([])}>Forget selection</button>
          </Show>
          <Show when={runs.queue()} fallback={
            <Show when={checkedCells().length}>
              <button onClick={() => void runs.runCells(checkedCells())}>Run selected ({checkedCells().length})</button>
              <button onClick={() => saveSelection(checkedCells().map(cell => cell.id))}>Save selection</button>
            </Show>
          }>{job => <>
            <span role="status">Queue {job().index + 1} / {job().total}</span>
            <button onClick={() => selectParagraph(job().id)}>Go to cell</button>
            <button onClick={runs.stopQueue}>Stop queue</button>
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
              if (edits.dirtyIds().has(pid) || !drafts.restore(cell(), { title, text })) {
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
          <button onClick={() => { edits.retry(pid); }}>Retry save</button>
          <button onClick={() => void edits.discardUnconfirmed(pid)}>Use server</button>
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
            <Show when={review().base}><button onClick={() => void edits.merge(pid, () => { details.open = true; }).catch(reportError)}>Combine edits</button></Show>
            <button onClick={() => edits.useServer(pid)}>Use server</button>
            <button onClick={() => edits.keepLocal(pid)}>Save local</button>
          </div>;
        }}</Show>}
      </For>
      <Show when={note()} fallback={<Show when={!error()}><div class="nothing">Loading note…</div></Show>}>
        {(n) => (
          <div class="pg-scroll" ref={el => { scrollEl = el; widthObserver?.observe(el); }}>
            <div class="pblocks">
              <Show when={visibleForms(noteForms.cell()).length}>
                <div class="note-forms" role="group" aria-labelledby={noteFormsLabel} onFocusOut={() => void noteForms.save()}>
                  <span id={noteFormsLabel}>Values for all cells</span>
                  <CellForms cell={noteForms.cell()} passwords={noteForms.passwords()} value={name => forms.value(noteForms.cell(), name)}
                    edit={(name, value) => forms.edit(noteForms.cell(), name, value)}
                    disabled={!hasLive()} run={() => void noteForms.save()} />
                  <span role="status">{hasLive() === false ? NOTE_FORMS_NEED_LIVE : ""}</span>
                  <Show when={hasLive() === false && forms.isChanged(noteForms.cell())}>
                    {/* A click must not move the focus, because a field without focus starts a save. */}
                    <button onMouseDown={(e) => e.preventDefault()} onClick={noteForms.discard}>Discard changes</button>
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
                    const reported = runs.progress();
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
                  const runInfo = () => <RunInfo cell={p()} server={serverKey(props.conn)} elapsed={runTimes.elapsed(pid)}
                    interpreter={resolveInterpreter(p().text ?? "", defaultGroup(), groups())}
                    busy={menuLoading() === pid && !groups()} locked={runs.isLocked(p())} chooseInterpreter={button => void openInterpreterMenu(pid, button)} />;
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
                              edits.rev(pid) || isExecuting(p().status) || el.contains(document.activeElement) ||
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
                              onInput={(e) => edits.editTitle(pid, e.currentTarget.value)}
                              onBlur={() => void edits.flushTitle(pid)}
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
                                onClick={(e) => { e.stopPropagation(); runs.toggle(p()); }}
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
                                  onSave={(text) => edits.editText(pid, text)}
                                  handleRef={(handle) => registerEditor(pid, handle)}
                                  onRun={() => void runs.run(pid)}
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
                                disabled={runs.isLocked(p())} run={() => void runs.run(pid)}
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
                                    setHeight={(index, height, type) => configs.change([pid], config => withOutputHeight(config, index, height, type))}
                                    setChart={(index, chart) => configs.change([pid], config => withSavedChart(config, index, chart), true)}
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
          onClose={() => { setSettingsOpen(false); interpreters.refreshGroups(); }}
        />
      </Show>
    </div>
  );
}
