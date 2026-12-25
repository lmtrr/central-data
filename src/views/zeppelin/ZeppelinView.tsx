import { createEffect, createMemo, createSignal, createUniqueId, For, lazy, on, onCleanup, onMount, Show, untrack } from "solid-js";
import FastForward from "lucide-solid/icons/fast-forward";
import Square from "lucide-solid/icons/square";
import Paintbrush from "lucide-solid/icons/paintbrush";
import ArrowLeft from "lucide-solid/icons/arrow-left";
import ArrowRight from "lucide-solid/icons/arrow-right";
import Ellipsis from "lucide-solid/icons/ellipsis";
import SettingsIcon from "lucide-solid/icons/settings";
import WrapText from "lucide-solid/icons/text-wrap";
import Search from "lucide-solid/icons/search";
import NotebookNavigator, { registerSymbols, type Mode } from "./NotebookNavigator";
import { openLink } from "../../links";
import { callSidecar } from "../../sidecar";
import { connExtras } from "../../connections/params";
import { cachedQuery, queryClient } from "../spark/query";
import type { Connection } from "../../connections/types";
import type { ZeppelinNote, ZeppelinParagraph } from "../../zeppelin/types";
import { cellTitle, columnWidth, is404, isCollapsed, isExecuting } from "../../zeppelin/helpers";
import { notebookIntelligence } from "../../zeppelin/intelligence";
import { serverKey } from "../../zeppelin/serverClock";
import { announceChange } from "../../zeppelin/noteCommands";
import { noteLink, sharedNoteLink } from "../../zeppelin/noteList";
import { invalidateIndex } from "../../zeppelin/indexEvents";
import { isComposingKey } from "../../composition";
import { formEdits, passwordNames, visibleForms } from "../../zeppelin/forms";
import PopupMenu, { type MenuItem } from "../../components/PopupMenu";
import { copyOrReport } from "../../clipboard";
import { createCellConfigs } from "./cellConfigs";
import { createCellEdits, type RevSnapshot } from "./cellEdits";
import { cellLocations } from "./cellLocations";
import { createCellPlaces } from "./cellPlaces";
import { createCellRuns } from "./cellRuns";
import { createCellSelection } from "./cellSelection";
import { createCellStructure } from "./cellStructure";
import { createCellVisibility } from "./cellVisibility";
import { createInterpreterMenu } from "./interpreterMenu";
import type { Notebook, NoteChange } from "./notebook";
import { createNoteForms } from "./noteForms";
import { createNoteInterpreters } from "./noteInterpreters";
import { createNoteSync } from "./noteSync";
import { createRunTimes } from "./runTimes";
import CellForms from "./CellForms";
import NotebookCell, { CellGap, type CellParts } from "./NotebookCell";
import DraftNotices from "./DraftNotices";
import QueueBar, { QueueWarning } from "./QueueBar";
import { isDisabled } from "./CellStatus";
import { registerBreadcrumb, registerHeaderActions, registerTabStatus, unregisterHeaderChrome } from "../../breadcrumb";
import { onFindRequest } from "../../find";
import { onRefreshRequest } from "../../refresh";
import { reportInfo } from "../../status";
import { setSetting, setting } from "../../store";
import { activateTab, setTabTitle } from "../../tabs";
import { onAppSelection } from "../../viewRequests";

const NOTE_FORMS_NEED_LIVE = "The app needs the live connection to change these values.";
const INDEX_CHANGES = /^zeppelin\.paragraph\.(add|update|move|delete)$/;
const NOTE_CHANGES = /^zeppelin\.(paragraph\.(add|update|move|delete|config)|live\.(defaultInterpreter|noteParams))$/;
const NOTE_GONE = "This note is not on the server now.";
const LAST_COPY_NOTE = " The cells show the last copy, and the app keeps your unsaved text.";
const COPY_LIMIT = 10;
const RECENT_LIMIT = 20;
const MAX_COPY_LENGTH = 32768;
const WIDTH_CHOICES = [["Full", 12], ["3/4", 9], ["2/3", 8], ["1/2", 6], ["1/3", 4], ["1/4", 3]] as const;
const CellHistory = lazy(() => import("./CellHistory"));
const ZeppelinSettingsDialog = lazy(() => import("./ZeppelinSettingsDialog"));
const SparkActivity = lazy(() => import("./SparkActivity"));
const DataExplorer = lazy(() => import("./DataExplorer"));
const TemplatePanel = lazy(() => import("./TemplatePanel"));
const RunHistory = lazy(() => import("./RunHistory"));

/** An element loses the focus when a new order of the cells moves it in the page. */
function keepFocus(change: () => void) {
  const focused = document.activeElement;
  change();
  const isLost = document.activeElement === document.body;
  if (isLost && focused instanceof HTMLElement && focused.isConnected) focused.focus({ preventScroll: true });
}

interface Props {
  conn: Connection;
  noteId: string;
  tabKey: string;
  active?: boolean;
}

export default function ZeppelinView(props: Props) {
  const [note, updateNote] = createSignal<ZeppelinNote | null>(null);
  const setNote = (next: NoteChange) => keepFocus(() => updateNote(next));
  const [error, setError] = createSignal<string | null>(null);
  const [gapIndex, setGapIndex] = createSignal<number | null>(null);
  const [moreAt, setMoreAt] = createSignal<{ x: number; y: number } | null>(null);
  const [paraMenu, setParaMenu] = createSignal<{ x: number; y: number; pid: string } | null>(null);
  // The cells do not exist yet here, so the members read them later.
  const notebook: Notebook = {
    noteId: props.noteId, tabKey: props.tabKey, connectionId: props.conn.id,
    api, note, setNote,
    cells: () => paragraphs(), ids: () => ids(), cell: pid => byId().get(pid), editor: pid => places.handles.get(pid),
    patchCell: patchParagraph, select: pid => places.select(pid), reload: load,
    session: () => sync.session(), isDisposed: () => disposed,
    readRevision: () => sync.revision(), dropOlderReads: () => sync.dropOlderReads(),
    handleError: handleParagraphError,
  };
  const places = createCellPlaces(notebook, p => visibility.isOpen(p));
  const { selected, setSelected, handles, focusBlock } = places;
  const interpreters = createNoteInterpreters(notebook);
  const { groups, defaultGroup, resolver } = interpreters;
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
  const [wrap, setWrap] = createSignal(setting("zeppelin.wrap", false));
  const [readFromServer, setReadFromServer] = createSignal(false);
  let fetched = false;
  const removed404 = new Set<string>();
  const forms = formEdits();
  const [dropIndex, setDropIndex] = createSignal<number>();
  let disposed = false;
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
    if (isCollapsed(p.config ?? undefined)) visibility.setCollapsed(p, false);
    visibility.showCode(id);
    places.select(id);
  }
  const intelligence = notebookIntelligence(props.tabKey, note, () => sync.session(), (pid, text) => edits.editText(pid, text), async (id) => {
    reveal(id);
    await handles.get(id)?.focus("start");
  }, resolver, () => interpreters.isChecking() || !readFromServer() ? undefined : defaultGroup());

  // The read of the note can start at once, and it uses the edits and the sync.
  const edits = createCellEdits(notebook, historyKey);
  const sync = createNoteSync(notebook, {
    conn: () => props.conn, isVisible: () => props.active !== false, edits, interpreters,
    runs: () => runs, structure: () => structure, noteForms: () => noteForms,
    setError, isGone: isNoteGone, showGone: showNoteGone, isMissing: () => !!error()?.startsWith(NOTE_GONE), wasRead: () => setReadFromServer(true),
    selectFirst: pid => { if (!selected()) setSelected(pid ?? null); },
  });
  const visibility = createCellVisibility(notebook, () => configs);
  const { isHidden } = visibility;
  const { drafts } = edits;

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
      const revision = sync.revision();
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
    if (n && res.revision !== sync.revision()) return untrack(sync.dropRead);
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
    sync.start();
  });
  onCleanup(() => {
    disposed = true;
    window.removeEventListener("pagehide", drafts.flush);
    window.removeEventListener("central-data:flush-drafts", drafts.flush);
    document.removeEventListener("visibilitychange", drafts.flush);
    drafts.flush();
    sync.stop();
    offRefresh();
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
  const selection = createCellSelection(notebook);
  const ids = createMemo(() => paragraphs().map(p => p.id), [] as string[], {
    equals: (a, b) => a.length === b.length && a.every((id, i) => id === b[i]),
  });
  const selectedIndex = createMemo(() => ids().indexOf(selected() ?? ""));
  const loaded = createMemo(() => !!note());
  const noteForms = createNoteForms(notebook, { code: noteCode, edits: forms, runningCount: () => runs.runningCount() });
  const runs = createCellRuns(notebook, {
    conn: () => props.conn, isVisible: () => props.active !== false, edits, configs, interpreters, noteForms, forms,
    resync: () => void sync.resync(), sync: () => void sync.tick(),
  });
  const structure = createCellStructure(notebook, { edits, runs, visibility, focusNew: places.focusNew, forget: forgetDeleted });
  const interpreterMenu = createInterpreterMenu(notebook, { edits, runs, structure, interpreters });
  const [draftRevision, refreshDrafts] = createSignal(0);
  const missingDrafts = createMemo(() => {
    draftRevision();
    return loaded() ? drafts.missing(ids()).filter(draft => !structure.isDeleting(draft.id)) : [];
  });
  const firstErrorIndex = createMemo(() => paragraphs().findIndex((p) => p.status === "ERROR"));

  function isNoteGone(e: unknown) {
    return is404(e) && /No such note/i.test(String(e));
  }

  function showNoteGone() {
    untrack(runs.endAll);
    if (untrack(error)?.startsWith(NOTE_GONE)) return;
    announceChange(props.conn);
    setError(untrack(note) ? NOTE_GONE + LAST_COPY_NOTE : NOTE_GONE);
  }

  function dropRemoved(pid: string) {
    const n = note();
    if (n) setNote({ ...n, paragraphs: n.paragraphs.filter((x) => x.id !== pid) });
    if (!removed404.has(pid)) {
      removed404.add(pid);
      if (!structure.isDeleting(pid)) reportInfo("Cell was removed on the server");
    }
    void sync.resync();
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

  // A search result names a cell by its position in the note.
  createEffect(() => {
    if (!loaded()) return;
    onAppSelection(props.tabKey, (position) => {
      const id = ids()[Number(position) - 1];
      if (!id) return;
      reveal(id);
      places.follow(id);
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
            <a href="#" class="note-status-link" onClick={(e) => { e.preventDefault(); places.select(pid()); }}>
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
        <button class="icon-btn" title="Clear all outputs" onClick={() => void structure.clearOutputs()}><Paintbrush /></button>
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

  // Two adjacent cells share a place, so only the last cell has a mark after it.
  const dropMark = (index: number) => {
    if (dropIndex() === index) return "drop-before";
    return dropIndex() === index + 1 && index === ids().length - 1 ? "drop-after" : "";
  };

  function setEnabled(pid: string, enabled: boolean) {
    configs.change([pid], config => ({ ...config, enabled }));
  }

  async function editCode(pid: string) {
    visibility.showCode(pid);
    await handles.get(pid)?.focus("end");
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
      { label: "Restart Interpreter…", onClick: () => void interpreterMenu.restart(p.id) },
      { label: "", separator: true },
      { label: "Duplicate Cell", onClick: atCell(index => structure.insert([structure.copy(p)], index + 1)) },
      { label: "Split at Cursor", disabled: handles.get(p.id)?.cursor() === undefined || isExecuting(p.status) || !!runs.queue(),
        onClick: () => void structure.split(p.id) },
      { label: selection.copies().length ? `Paste Below (${selection.copies().length})` : "Paste Below", disabled: !selection.copies().length,
        onClick: atCell(index => structure.insert(selection.copies(), index + 1)) },
      { label: "Move Up", disabled: isFirst, onClick: () => void structure.move(p.id, -1) },
      { label: "Move Down", disabled: isLast, onClick: () => void structure.move(p.id, 1) },
      { label: "", separator: true },
      { label: isHidden(p, "code") ? "Show Code" : "Hide Code", onClick: () => visibility.hideInNote(p, "code", !isHidden(p, "code")) },
      { label: isHidden(p, "result") ? "Show Result" : "Hide Result", onClick: () => visibility.hideInNote(p, "result", !isHidden(p, "result")) },
      { label: isDisabled(p) ? "Enable Cell" : "Disable Cell", disabled: isExecuting(p.status),
        onClick: () => setEnabled(p.id, isDisabled(p)) },
      { label: "Width", submenu: WIDTH_CHOICES.map(([label, columns]) => ({
        label, checked: columnWidth(p.config) === columns, onClick: () => configs.setColumns(p.id, columns),
      })) },
      { label: "Local History", onClick: () => setHistoryCell(p.id) },
      { label: "", separator: true },
      { label: "Delete…", danger: true, onClick: () => void structure.remove(p.id) },
    ];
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
    const disabled = !ids().length;
    const all = (test: (p: ZeppelinParagraph) => boolean) => !disabled && paragraphs().every(test);
    const allCode = all(p => isHidden(p, "code"));
    const allResult = all(p => isHidden(p, "result"));
    const allCollapsed = all(p => isCollapsed(p.config ?? undefined));
    return [
      { label: "Data Explorer", checked: explorer(), onClick: () => setExplorer(!explorer()) },
      { label: "Run History", checked: historyOpen(), onClick: () => setHistoryOpen(!historyOpen()) },
      { label: "Spark Activity", checked: activity(), onClick: () => setActivity(!activity()) },
      { label: "", separator: true },
      { label: allCode ? "Show All Code" : "Hide All Code", disabled, onClick: () => visibility.hideInTab(ids(), "code", !allCode) },
      { label: allResult ? "Show All Output" : "Hide All Output", disabled, onClick: () => visibility.hideInTab(ids(), "result", !allResult) },
      { label: allCollapsed ? "Expand All" : "Collapse All", disabled, onClick: () => visibility.collapseAll(!allCollapsed) },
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
      void structure.add(i === -1 ? undefined : i + 1);
      return;
    }
    if (e.key.toLowerCase() === "m" && e.shiftKey && e.metaKey) {
      e.preventDefault();
      if (pid) void structure.joinWithNext(pid);
      return;
    }
    if (e.altKey && e.metaKey && arrow) {
      e.preventDefault();
      if (!pid) return;
      void structure.move(pid, delta);
      places.select(pid);
      return;
    }
    if (e.altKey && !e.metaKey && arrow) {
      e.preventDefault();
      places.moveSelection(delta, inEditor ? "editor" : onBlock ? "block" : "none");
      return;
    }
    if (!onBlock || e.altKey || e.metaKey || e.ctrlKey) return;
    if (arrow) {
      e.preventDefault();
      places.moveSelection(delta, "block");
      return;
    }
    if (e.key === "Enter" && pid) {
      e.preventDefault();
      if (!onCollapsed) return void editCode(pid);
      const cell = byId().get(pid);
      if (cell) visibility.setCollapsed(cell, false);
      focusBlock(pid);
    }
  }

  function rulerMarks() {
    const ps = paragraphs();
    return ps.map((p, i) => ({
      pid: p.id,
      top: ((i + 0.5) / ps.length) * 100,
      cls: p.status === "ERROR" ? "error" : (p.status === "RUNNING" || p.status === "PENDING" ? "running" : ""),
    })).filter((m) => m.cls !== "");
  }

  const parts: CellParts = {
    conn: () => props.conn, notebook, places, edits, configs, visibility, structure, selection, runs, runTimes, interpreters, interpreterMenu,
    forms, intelligence, passwords: pid => passwords().get(pid), wrap,
    isGapVisible: index => gapIndex() === index || selectedIndex() + 1 === index, showGap: setGapIndex,
    dropMark, showDrop: setDropIndex, menuItems: paragraphItems, openMenu: setParaMenu, reveal, editCode,
    edited: refreshNavigator, copied: rememberCopy,
    focused: pid => setRecent(previous => [pid, ...previous.filter(id => id !== pid)].slice(0, RECENT_LIMIT)),
  };

  return (
    <div class="zeppelin-view" onKeyDown={onKeyDown}>
      <QueueWarning notebook={notebook} runs={runs} />
      <Show when={templates()}><TemplatePanel close={() => setTemplates(false)} /></Show>
      <Show when={historyOpen()}>
        <RunHistory server={serverKey(props.conn)} runs={runTimes.runs()} ids={ids()} label={id => { const p = byId().get(id); return p ? cellTitle(p) : ""; }} select={places.select} close={() => setHistoryOpen(false)}
          keep={runTimes.keep()} toggle={runTimes.toggleKeep} />
      </Show>
      <Show when={explorer() && note()}>{current =>
        <DataExplorer server={serverKey(props.conn)} note={current()} workspace={intelligence.workspace} resolve={resolver()} busy={structure.inspecting() || runs.running() || !!runs.queue()} run={structure.inspect} close={() => setExplorer(false)} />
      }</Show>
      <Show when={activity()}>
        <SparkActivity active={props.active !== false} noteId={props.noteId} ids={ids()} select={places.select} close={() => setActivity(false)} />
      </Show>
      <QueueBar notebook={notebook} runs={runs} selection={selection} copy={structure.copy} />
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
      <DraftNotices notebook={notebook} edits={edits} missing={missingDrafts()} restore={draft => structure.insert([draft])}
        discard={id => { drafts.discard(id); refreshDrafts(n => n + 1); }} />
      <Show when={note()} fallback={<Show when={!error()}><div class="nothing">Loading note…</div></Show>}>
        <div class="pg-scroll" ref={places.setScroller}>
          <div class="pblocks">
            <Show when={visibleForms(noteForms.cell()).length}>
              <div class="note-forms" role="group" aria-labelledby={noteFormsLabel} onFocusOut={() => void noteForms.save()}>
                <span id={noteFormsLabel}>Values for all cells</span>
                <CellForms cell={noteForms.cell()} passwords={noteForms.passwords()} value={name => forms.value(noteForms.cell(), name)}
                  edit={(name, value) => forms.edit(noteForms.cell(), name, value)}
                  disabled={!sync.hasLive()} run={() => void noteForms.save()} />
                <span role="status">{sync.hasLive() === false ? NOTE_FORMS_NEED_LIVE : ""}</span>
                <Show when={sync.hasLive() === false && forms.isChanged(noteForms.cell())}>
                  {/* A click must not move the focus, because a field without focus starts a save. */}
                  <button onMouseDown={(e) => e.preventDefault()} onClick={noteForms.discard}>Discard changes</button>
                </Show>
              </div>
            </Show>
            <For each={ids()}>
              {(pid, i) => <NotebookCell pid={pid} index={i()} parts={parts} />}
            </For>
            <CellGap index={ids().length} parts={parts} />
          </div>
          <Show when={rulerMarks().length > 0}>
            <div class="pg-ruler">
              <For each={rulerMarks()}>
                {(m) => (
                  <div
                    class={`pg-mark ${m.cls}`}
                    style={{ top: `${m.top}%` }}
                    onClick={() => places.select(m.pid)}
                  />
                )}
              </For>
            </div>
          </Show>
        </div>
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
      <Show when={interpreterMenu.menu()}>
        {(m) => <PopupMenu x={m().x} y={m().y} items={m().items} onClose={interpreterMenu.close} />}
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
