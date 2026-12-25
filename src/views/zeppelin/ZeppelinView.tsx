import { createEffect, createMemo, createSignal, For, lazy, on, onCleanup, onMount, Show, untrack } from "solid-js";
import PopupMenu from "../../components/PopupMenu";
import type { Connection } from "../../connections/types";
import { onFindRequest } from "../../find";
import { onRefreshRequest } from "../../refresh";
import { reportInfo } from "../../status";
import { setSetting, setting } from "../../store";
import { activateTab, setTabTitle } from "../../tabs";
import { onAppSelection } from "../../viewRequests";
import { formEdits, passwordNames } from "../../zeppelin/forms";
import { cellTitle, is404, isCollapsed } from "../../zeppelin/helpers";
import { notebookIntelligence } from "../../zeppelin/intelligence";
import { announceChange } from "../../zeppelin/noteCommands";
import { serverKey } from "../../zeppelin/serverClock";
import type { ZeppelinNote, ZeppelinParagraph } from "../../zeppelin/types";
import { createCellConfigs } from "./cellConfigs";
import { createCellEdits } from "./cellEdits";
import { cellLocations } from "./cellLocations";
import { createCellMoves } from "./cellMoves";
import { createCellPlaces } from "./cellPlaces";
import { createCellRuns } from "./cellRuns";
import { createCellSelection } from "./cellSelection";
import { createCellStructure } from "./cellStructure";
import { createCellVisibility } from "./cellVisibility";
import DraftNotices from "./DraftNotices";
import { createInterpreterMenu } from "./interpreterMenu";
import type { Notebook, NoteChange } from "./notebook";
import NotebookCell, { CellGap, type CellParts } from "./NotebookCell";
import NotebookNavigator, { registerSymbols, type Hit, type Mode } from "./NotebookNavigator";
import { createNoteForms } from "./noteForms";
import NoteFormsPanel from "./NoteFormsPanel";
import { registerNoteHeader } from "./noteHeader";
import { createNoteInterpreters } from "./noteInterpreters";
import { createNoteKeys } from "./noteKeys";
import { cellMenu, noteMenu } from "./noteMenus";
import { createNotePanels } from "./notePanels";
import { createNoteRead } from "./noteRead";
import { createNoteSync } from "./noteSync";
import OverviewRuler from "./OverviewRuler";
import QueueBar, { QueueWarning } from "./QueueBar";
import { createRunTimes } from "./runTimes";

const NOTE_GONE = "This note is not on the server now.";
const LAST_COPY_NOTE = " The cells show the last copy, and the app keeps your unsaved text.";
const COPY_LIMIT = 10;
const RECENT_LIMIT = 20;
const MAX_COPY_LENGTH = 32768;
const CellHistory = lazy(() => import("./CellHistory"));
const ZeppelinSettingsDialog = lazy(() => import("./ZeppelinSettingsDialog"));
const SparkActivity = lazy(() => import("./SparkActivity"));
const DataExplorer = lazy(() => import("./DataExplorer"));
const TemplatePanel = lazy(() => import("./TemplatePanel"));
const RunHistory = lazy(() => import("./RunHistory"));

/** Puts the item first, and drops its older copy and the items over the limit. */
const withRecent = (items: string[], item: string, limit: number) => [item, ...items.filter((x) => x !== item)].slice(0, limit);

const isNoteGone = (e: unknown) => is404(e) && /No such note/i.test(String(e));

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
  const conn = () => props.conn;
  const isVisible = () => props.active !== false;
  const [note, updateNote] = createSignal<ZeppelinNote | null>(null);
  const setNote = (next: NoteChange) => keepFocus(() => updateNote(next));
  const [error, setError] = createSignal<string | null>(null);
  const [readFromServer, setReadFromServer] = createSignal(false);
  const removed404 = new Set<string>();
  let disposed = false;

  const noteRead = createNoteRead({
    conn, noteId: props.noteId, isDisposed: () => disposed,
    editsNow: () => edits.snapshot(), revisionNow: () => sync.revision(),
    onNote({ note: read, atStart, revision }, isFromServer) {
      setError(null);
      if (note() && revision !== sync.revision()) return sync.dropRead();
      const cells = note() ? edits.applyRead(read.paragraphs, atStart) : read.paragraphs.map(drafts.recover);
      setNote({ ...read, paragraphs: cells });
      if (isFromServer) setReadFromServer(true);
      selectFirst(read.paragraphs[0]?.id);
    },
    onError: (message, reason) => (isNoteGone(reason) ? showNoteGone() : setError(message)),
  });

  // The cells do not exist yet here, so the members read them later.
  const notebook: Notebook = {
    noteId: props.noteId, tabKey: props.tabKey, connectionId: props.conn.id,
    api: noteRead.api, note, setNote,
    cells: () => paragraphs(), ids: () => ids(), cell: pid => byId().get(pid), editor: pid => places.handles.get(pid),
    patchCell, select: pid => places.select(pid), reload: noteRead.reload,
    session: () => sync.session(), isDisposed: () => disposed,
    readRevision: () => sync.revision(), dropOlderReads: () => sync.dropOlderReads(),
    handleError: handleCellError,
  };
  const places = createCellPlaces(notebook, p => visibility.isOpen(p));
  const { selected, setSelected, handles, focusBlock } = places;
  const interpreters = createNoteInterpreters(notebook);
  const { groups, defaultGroup, resolver } = interpreters;
  const forms = formEdits();
  const panels = createNotePanels();

  const [gapIndex, setGapIndex] = createSignal<number | null>(null);
  const [dropIndex, setDropIndex] = createSignal<number>();
  const [noteMenuAt, setNoteMenuAt] = createSignal<{ x: number; y: number } | null>(null);
  const [cellMenuAt, setCellMenuAt] = createSignal<{ x: number; y: number; pid: string } | null>(null);
  const [copiedTexts, setCopiedTexts] = createSignal<string[]>([]);
  const [wrap, setWrap] = createSignal(setting("zeppelin.wrap", false));
  const historyKey = `zeppelin.history:${props.tabKey}`;
  const [historyCell, setHistoryCell] = createSignal<string>();
  const [recent, setRecent] = createSignal<string[]>([]);
  // The text or the problems of a cell changed, and the navigator must search again.
  const [textRevision, setTextRevision] = createSignal(0);

  const [navigator, setNavigator] = createSignal<Mode>();
  const [symbol, setSymbol] = createSignal("");
  const [findRequests, setFindRequests] = createSignal(0);
  function openNavigator(mode: Mode, name = "") {
    setSymbol(name);
    setNavigator(mode);
    setFindRequests(count => count + 1);
  }

  const locations = cellLocations({
    selected, editor: id => handles.get(id), exists: id => byId().has(id), show: id => reveal(id, false),
  });

  function reveal(id: string, record = true) {
    const p = byId().get(id);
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
  const { drafts } = edits;
  const moves = createCellMoves(notebook);
  const sync = createNoteSync(notebook, {
    conn, isVisible, edits, interpreters,
    runs: () => runs, moves, noteForms: () => noteForms,
    setError, isGone: isNoteGone, showGone: showNoteGone, isMissing: () => !!error()?.startsWith(NOTE_GONE),
    wasRead: () => setReadFromServer(true), selectFirst,
  });
  const visibility = createCellVisibility(notebook, () => configs);
  noteRead.start();
  onMount(noteRead.reload);

  const path = createMemo(() => (note()?.path ?? note()?.name ?? "").split("/").filter(Boolean), [], {
    equals: (a, b) => a.join("/") === b.join("/"),
  });
  createEffect(() => {
    const title = path().at(-1);
    if (title) setTabTitle(props.tabKey, title);
  });
  createEffect(on(path, (_, previous) => { if (previous?.length) announceChange(props.conn); }));
  onCleanup(onRefreshRequest(props.tabKey, noteRead.reload));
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
  });

  const configs = createCellConfigs(notebook);
  const paragraphs = configs.cells;
  const byId = createMemo(() => new Map(paragraphs().map(p => [p.id, p])));
  const ids = createMemo(() => paragraphs().map(p => p.id), [] as string[], {
    equals: (a, b) => a.length === b.length && a.every((id, i) => id === b[i]),
  });
  const selectedIndex = createMemo(() => ids().indexOf(selected() ?? ""));
  const loaded = createMemo(() => !!note());
  registerSymbols({
    get defaultInterpreter() { return note()?.defaultInterpreterGroup; },
    connection: props.conn.id,
    handles, get paragraphs() { return paragraphs(); }, get revision() { return textRevision(); },
    get title() { return `${props.conn.name} / ${note()?.name ?? props.noteId}`; },
    jump(hit) {
      activateTab(props.tabKey);
      queueMicrotask(() => { if (!disposed) void openHit(hit); });
    },
  });
  const passwords = createMemo<ReadonlyMap<string, ReadonlySet<string>>>(known => new Map(paragraphs()
    .filter(p => p.settings?.forms)
    .map(p => [p.id, passwordNames(p, known.get(p.id), drafts.reviews().get(p.id)?.remote.text)])), new Map());
  const noteCode = createMemo(() => paragraphs()
    .flatMap(p => [p.text ?? "", drafts.reviews().get(p.id)?.remote.text ?? ""]).join("\n"));

  const selection = createCellSelection(notebook);
  const noteForms = createNoteForms(notebook, { code: noteCode, edits: forms, runningCount: () => runs.runningCount() });
  const runs = createCellRuns(notebook, {
    conn, isVisible, edits, configs, interpreters, noteForms, forms,
    resync: () => void sync.resync(), sync: () => void sync.tick(),
  });
  const structure = createCellStructure(notebook, { edits, runs, visibility, prepareFocus: places.prepareFocus, forget: forgetDeleted });
  const interpreterMenu = createInterpreterMenu(notebook, { edits, runs, structure, interpreters });
  const runTimes = createRunTimes({ tabKey: props.tabKey, cells: paragraphs, loaded, readFromServer, isVisible });
  const [draftRevision, refreshDrafts] = createSignal(0);
  const missingDrafts = createMemo(() => {
    draftRevision();
    return loaded() ? drafts.missing(ids()).filter(draft => !structure.isDeleting(draft.id)) : [];
  });

  function selectFirst(pid: string | undefined) {
    if (untrack(selected) === null && pid) setSelected(pid);
  }

  function showNoteGone() {
    untrack(runs.endAll);
    if (untrack(error)?.startsWith(NOTE_GONE)) return;
    announceChange(props.conn);
    setError(untrack(note) ? NOTE_GONE + LAST_COPY_NOTE : NOTE_GONE);
  }

  function dropCell(pid: string) {
    const n = note();
    if (n) setNote({ ...n, paragraphs: n.paragraphs.filter(p => p.id !== pid) });
  }

  function dropRemoved(pid: string) {
    dropCell(pid);
    if (!removed404.has(pid)) {
      removed404.add(pid);
      if (!structure.isDeleting(pid)) reportInfo("Cell was removed on the server");
    }
    void sync.resync();
  }

  function handleCellError(pid: string, e: unknown): boolean {
    if (!is404(e)) return false;
    if (isNoteGone(e)) showNoteGone();
    else dropRemoved(pid);
    return true;
  }

  function patchCell(p: Partial<ZeppelinParagraph> & { id: string }) {
    const n = note();
    if (n) setNote({ ...n, paragraphs: n.paragraphs.map(x => (x.id === p.id ? { ...x, ...p } : x)) });
  }

  function forgetDeleted(pid: string, order: string[]) {
    removed404.add(pid);
    edits.dropTitleTimer(pid);
    dropCell(pid);
    if (selected() === pid) {
      const index = order.indexOf(pid);
      const neighbors = [...order.slice(index + 1), ...order.slice(0, index).reverse()];
      setSelected(neighbors.find(id => byId().has(id)) ?? null);
    }
    // Removing the cell closes its editor, which can write the draft again. Discard it last.
    discardDraft(pid);
  }

  function discardDraft(pid: string) {
    drafts.discard(pid);
    refreshDrafts(count => count + 1);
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

  // Two adjacent cells share a place, so only the last cell has a mark after it.
  const dropMark = (index: number) => {
    if (dropIndex() === index) return "drop-before";
    return dropIndex() === index + 1 && index === ids().length - 1 ? "drop-after" : "";
  };

  async function editCode(pid: string) {
    visibility.showCode(pid);
    await handles.get(pid)?.focus("end");
  }

  /** The result is false if the cell does not have the text of the hit now. */
  async function openHit(hit: Hit, replacement?: string, record?: boolean): Promise<boolean> {
    reveal(hit.id, record);
    const isDone = await handles.get(hit.id)?.select(hit.from, hit.to, hit.text, replacement) === true;
    if (!isDone) reportInfo("The cell changed. Search again.");
    return isDone;
  }

  async function navigate(hit: Hit, replacement?: string, record?: boolean): Promise<boolean> {
    if (replacement !== undefined && drafts.reviews().has(hit.id)) {
      reportInfo("Resolve the draft before replacing text.");
      return false;
    }
    const isDone = await openHit(hit, replacement, record);
    if (isDone && replacement === undefined) setNavigator(undefined);
    return isDone;
  }

  function closeNavigator() {
    setNavigator(undefined);
    const pid = selected();
    if (pid) focusBlock(pid);
  }

  function restoreVersion(cell: ZeppelinParagraph, title: string, text: string) {
    if (edits.dirtyIds().has(cell.id) || !drafts.restore(cell, { title, text })) {
      return reportInfo("Save or resolve the current edits first.");
    }
    handles.get(cell.id)?.replace(text);
    patchCell({ id: cell.id, title, text });
    setHistoryCell(undefined);
    reveal(cell.id);
  }

  function toggleWrap() {
    setSetting("zeppelin.wrap", setWrap(!wrap()));
  }

  function titleOf(pid: string): string {
    const cell = byId().get(pid);
    return cell ? cellTitle(cell) : "";
  }

  const parts: CellParts = {
    conn, notebook, places, edits, configs, visibility, structure, moves, selection, runs, runTimes, interpreters, interpreterMenu,
    forms, intelligence, passwords: pid => passwords().get(pid), wrap,
    isGapVisible: index => gapIndex() === index || selectedIndex() + 1 === index, showGap: setGapIndex,
    dropMark, showDrop: setDropIndex, menuItems: cell => cellMenu(parts, cell, setHistoryCell), openMenu: setCellMenuAt, reveal, editCode,
    edited: () => setTextRevision(n => n + 1),
    copied: text => { if (text.length <= MAX_COPY_LENGTH) setCopiedTexts(texts => withRecent(texts, text, COPY_LIMIT)); },
    focused: pid => setRecent(pids => withRecent(pids, pid, RECENT_LIMIT)),
  };
  const onKeyDown = createNoteKeys(parts, { locations, openNavigator });
  registerNoteHeader(notebook, {
    path, runs, structure, locations, wrap, toggleWrap,
    toggleFind: () => (navigator() ? setNavigator(undefined) : openNavigator("Find")),
    openSettings: panels.settings.open, openMenu: setNoteMenuAt,
  });

  return (
    <div class="zeppelin-view" onKeyDown={onKeyDown}>
      <QueueWarning notebook={notebook} runs={runs} />
      <Show when={panels.templates.isOpen()}><TemplatePanel close={panels.templates.close} /></Show>
      <Show when={panels.runHistory.isOpen()}>
        <RunHistory server={serverKey(props.conn)} runs={runTimes.runs()} ids={ids()} label={titleOf} select={places.select}
          close={panels.runHistory.close} keep={runTimes.keep()} toggle={runTimes.toggleKeep} />
      </Show>
      <Show when={panels.explorer.isOpen() && note()}>
        {current => (
          <DataExplorer server={serverKey(props.conn)} note={current()} workspace={intelligence.workspace} resolve={resolver()}
            busy={structure.inspecting() || runs.running() || !!runs.queue()} run={structure.inspect} close={panels.explorer.close} />
        )}
      </Show>
      <Show when={panels.activity.isOpen()}>
        <SparkActivity active={isVisible()} noteId={props.noteId} ids={ids()} select={places.select} close={panels.activity.close} />
      </Show>
      <QueueBar notebook={notebook} runs={runs} selection={selection} copy={structure.copy} />
      <Show when={historyCell()} keyed>
        {pid => (
          <Show when={byId().get(pid)}>
            {cell => (
              <CellHistory note={props.tabKey} cell={cell()} enabled={setting(historyKey, false)}
                enable={enabled => setSetting(historyKey, enabled)} close={() => setHistoryCell(undefined)}
                restore={(title, text) => restoreVersion(cell(), title, text)} />
            )}
          </Show>
        )}
      </Show>
      <Show when={navigator()} keyed>
        {mode => (
          <NotebookNavigator mode={mode} findRequests={findRequests()} connection={props.conn.id}
            defaultInterpreter={note()?.defaultInterpreterGroup} symbol={symbol()} handles={handles} recent={recent()}
            revision={textRevision()} paragraphs={paragraphs()} close={closeNavigator} navigate={navigate} />
        )}
      </Show>
      <Show when={error()}>
        <div class="error-banner"><span class="msg">{error()}</span><button onClick={noteRead.reload}>Retry</button></div>
      </Show>
      <DraftNotices notebook={notebook} edits={edits} missing={missingDrafts()} restore={draft => structure.insert([draft])} discard={discardDraft} />
      <Show when={note()} fallback={<Show when={!error()}><div class="nothing">Loading note…</div></Show>}>
        <div class="pg-scroll" ref={places.setScroller}>
          <div class="pblocks">
            <NoteFormsPanel noteForms={noteForms} edits={forms} hasLive={sync.hasLive()} />
            <For each={ids()}>
              {(pid, i) => <NotebookCell pid={pid} index={i()} parts={parts} />}
            </For>
            <CellGap index={ids().length} parts={parts} />
          </div>
          <OverviewRuler cells={paragraphs()} select={places.select} />
        </div>
      </Show>
      <Show when={noteMenuAt()}>
        {at => (
          <PopupMenu x={at().x} y={at().y} onClose={() => setNoteMenuAt(null)}
            items={noteMenu(parts, panels, { texts: copiedTexts, clear: () => setCopiedTexts([]) })} />
        )}
      </Show>
      <Show when={cellMenuAt()}>
        {at => {
          const cell = byId().get(at().pid);
          return cell && <PopupMenu x={at().x} y={at().y} items={parts.menuItems(cell)} onClose={() => setCellMenuAt(null)} />;
        }}
      </Show>
      <Show when={interpreterMenu.menu()}>
        {menu => <PopupMenu x={menu().x} y={menu().y} items={menu().items} onClose={interpreterMenu.close} />}
      </Show>
      <Show when={panels.settings.isOpen()}>
        <ZeppelinSettingsDialog conn={props.conn} note={note()} noteId={props.noteId} groups={groups()}
          onClose={() => { panels.settings.close(); interpreters.refreshGroups(); }} />
      </Show>
    </div>
  );
}
