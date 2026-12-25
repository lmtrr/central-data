import { compareNames } from "../../sortOrder";
import { counted } from "../../format";
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import { watchIndex } from "../../zeppelin/indexEvents";
import { callSidecar } from "../../sidecar";
import { connExtras } from "../../connections/params";
import { queryFrom } from "../spark/query";
import { noteCommands } from "../../zeppelin/noteCommands";
import { noteListQuery, noteTabKey, noteTitle, openNote, updateNoteTabs } from "../../zeppelin/noteList";
import FilterInput from "../../components/FilterInput";
import DataTable, { type Col } from "../../components/DataTable";
import RefreshButton from "../../components/RefreshButton";
import type { Connection } from "../../connections/types";
import type { ZeppelinNoteInfo } from "../../zeppelin/types";
import { declarations } from "./NotebookNavigator";
import { onRefreshRequest } from "../../refresh";
import { promptDialog } from "../../dialogs";
import { NOTES_CHANGED_EVENT } from "../../dragdrop";
import { reportError } from "../../status";
import { requestAppSelection } from "../../viewRequests";
import CodeXml from "lucide-solid/icons/code-xml";
import FilePlus from "lucide-solid/icons/file-plus";
import Notebook from "lucide-solid/icons/notebook";
import { registerHeaderActions, unregisterHeaderChrome } from "../../breadcrumb";
import SavedTables from "./SavedTables";

const notePath = (note: ZeppelinNoteInfo) => note.path ?? note.name;

function noteFolder(note: ZeppelinNoteInfo): string {
  const folders = notePath(note).split("/").filter(Boolean).slice(0, -1);
  return `/${folders.join("/")}`;
}

const COLUMNS: Col<ZeppelinNoteInfo>[] = [
  { id: "name", header: "Name", accessor: noteTitle, icon: () => Notebook, width: 320, flexible: true },
  { id: "folder", header: "Folder", accessor: noteFolder, width: 280 },
  { id: "id", header: "ID", accessor: (n) => n.id, width: 140 },
];

const MAX_HITS = 100;
const INDEX_REFRESH_MS = 200;
type SymbolHit = { note: ZeppelinNoteInfo; name: string; cell: number };

export function NoteIndex(props: { connection: string; notes: ZeppelinNoteInfo[]; read: (id: string) => Promise<string[]>; open: (note: ZeppelinNoteInfo, cell: number) => void }) {
  const [hits, setHits] = createSignal<SymbolHit[]>([], { equals: false });
  const [query, setQuery] = createSignal("");
  const [running, setRunning] = createSignal(false);
  const [unavailable, setUnavailable] = createSignal<ZeppelinNoteInfo[]>([]);
  const [status, setStatus] = createSignal("");
  const visible = createMemo(() => {
    const needle = query().trim().toLowerCase();
    const result: SymbolHit[] = [];
    for (const hit of hits()) {
      if (hit.name.toLowerCase().includes(needle) || (hit.note.path ?? hit.note.name).toLowerCase().includes(needle)) result.push(hit);
      if (result.length === MAX_HITS) break;
    }
    return result;
  });
  let generation = 0;
  const listing = createMemo(() => JSON.stringify(props.notes.map(n => [n.id, n.name, n.path])));
  createEffect(on(listing, clear, { defer: true }));
  watchIndex(id => { if (id === props.connection) clear(); });
  onCleanup(() => { generation++; });
  function clear() {
    generation++;
    setRunning(false);
    setHits([]);
    setUnavailable([]);
    setQuery("");
    setStatus("");
  }
  async function scan(retry = false) {
    const notes = retry ? unavailable() : props.notes;
    if (!retry) clear();
    const current = generation;
    const failures: ZeppelinNoteInfo[] = [];
    const found = [...hits()];
    let nextRefresh = 0;
    let published = found.length;
    setRunning(true);
    for (const [i, note] of notes.entries()) {
      setStatus(`Reading ${i + 1} of ${notes.length}`);
      try {
        const data = await props.read(note.id);
        if (current !== generation) return;
        data.forEach((text, cell) => {
          for (const match of text.matchAll(declarations)) found.push({ note, name: match[1], cell: cell + 1 });
        });
        if (found.length !== published && performance.now() >= nextRefresh) {
          // Publish the growing list without copying every earlier declaration on each read.
          setHits(found);
          published = found.length;
          nextRefresh = performance.now() + INDEX_REFRESH_MS;
        }
      } catch { failures.push(note); }
      if (current !== generation) return;
    }
    setHits(found);
    setUnavailable(failures);
    setStatus(`${counted(found.length, "declaration")}, ${counted(failures.length, "note")} unavailable`);
    setRunning(false);
  }
  return <section class="note-nav">
    <div class="note-nav-controls">
      <button disabled={!props.notes.length || running()} title="Reads each note to find declarations. The names stay in this tab." onClick={() => void scan()}>Index {counted(props.notes.length, "note")}</button>
      <Show when={!running() && unavailable().length}>
        <button onClick={() => void scan(true)}>Retry unavailable notes</button>
      </Show>
      <Show when={status()}>
        <span>{status()}</span>
        <button onClick={clear}>{running() ? "Stop indexing" : "Clear index"}</button>
      </Show>
      <Show when={hits().length}>
        <input aria-label="Search indexed declarations" placeholder="Declaration or notebook path" onInput={e => setQuery(e.currentTarget.value)} value={query()} />
      </Show>
    </div>
    <div class="note-hits"><For each={visible()}>{hit =>
      <button class="note-hit declaration-hit" onClick={() => props.open(hit.note, hit.cell)}>
        <code>{hit.name}</code><span>{hit.note.path ?? hit.note.name}</span><span>Cell {hit.cell}</span>
      </button>
    }</For></div>
  </section>;
}

export default function ZeppelinNotesView(props: { conn: Connection; tabKey: string }) {
  const [inspect, setInspect] = createSignal<ZeppelinNoteInfo>();
  const [filter, setFilter] = createSignal("");
  const [selected, setSelected] = createSignal<string | null>(null);
  const [codeSearch, setCodeSearch] = createSignal(false);
  const notes = queryFrom(() => noteListQuery(props.conn));
  onCleanup(onRefreshRequest(props.tabKey, notes.reload));
  // The tree does the same, but it does not exist while the sidebar is hidden or shows the databases.
  const onNotesChanged = (e: Event) => {
    if ((e as CustomEvent<string>).detail === props.conn.id) notes.reload();
  };
  onMount(() => window.addEventListener(NOTES_CHANGED_EVENT, onNotesChanged));
  onCleanup(() => window.removeEventListener(NOTES_CHANGED_EVENT, onNotesChanged));
  createEffect(on(notes.data, (list) => { if (list) updateNoteTabs(props.conn.id, list); }));
  createEffect(() => registerHeaderActions(props.tabKey,
    <RefreshButton connId={props.conn.id} onClick={notes.reload} />));
  onCleanup(() => unregisterHeaderChrome(props.tabKey));

  const rows = createMemo(() =>
    [...(notes.data() ?? [])].sort((a, b) => compareNames(notePath(a), notePath(b))),
  );
  // The user can type a part of the full path, which no single column has.
  const shownRows = createMemo(() => {
    const text = filter().trim().toLowerCase();
    return rows().filter((n) => notePath(n).toLowerCase().includes(text) || n.id.toLowerCase().includes(text));
  });

  const open = (note: ZeppelinNoteInfo) => openNote(props.conn, note);
  function openCell(note: ZeppelinNoteInfo, cell: number) {
    open(note);
    requestAppSelection(noteTabKey(props.conn.id, note.id), String(cell));
  }

  async function create() {
    const cleanPath = (text: string) => text.trim().replace(/^\/+|\/+$/g, "");
    const answer = await promptDialog({
      title: "New note", placeholder: "Folder/Note name", confirmLabel: "Create",
      problem: (text) => (cleanPath(text) ? null : "Enter a name for the note."),
    });
    if (answer === null) return;
    const path = cleanPath(answer);
    try {
      const id = await callSidecar<string>("zeppelin.note.create",
        { url: props.conn.url, ...connExtras(props.conn), path: `/${path}` }, props.conn.id);
      window.dispatchEvent(new CustomEvent(NOTES_CHANGED_EVENT, { detail: props.conn.id }));
      open({ id, name: path, path: `/${path}` });
    } catch (e) {
      reportError(e);
    }
  }

  return (
    <div class="editor" data-drop-kind="zeppelin" data-drop-conn={props.conn.id} data-drop-path="" data-drop-label="Import notes into Zeppelin">
      <Show when={inspect()} keyed>{note => <SavedTables conn={props.conn} note={note} close={() => setInspect(undefined)} />}</Show>
      <div class="toolbar">
        <FilterInput placeholder="Filter notes" value={filter()} onChange={setFilter} />
        <button onClick={() => void create()}><FilePlus size={13} /> New note</button>
        <button aria-pressed={codeSearch()} title="Find the notes that declare a table, a function or a variable"
          onClick={() => setCodeSearch(!codeSearch())}><CodeXml size={13} /> Search declarations</button>
      </div>
      <Show when={codeSearch() && props.conn} keyed>{conn =>
        <NoteIndex connection={conn.id} notes={rows()} open={openCell} read={noteId => invoke<string[]>("notebook_sources",
          { params: { url: conn.url, ...connExtras(conn), noteId }, connectionId: conn.id })} />
      }</Show>
      <div class="notes-grid">
        <DataTable
          tableKey={`zeppelin-notes:${props.conn.id}`}
          data={shownRows()}
          columns={COLUMNS}
          rowKey={(n) => n.id}
          selectedKey={selected()}
          onSelect={(n) => setSelected(n.id)}
          onOpen={open}
          rowMenu={note => [
            ...noteCommands(props.conn, note),
            { label: "", separator: true },
            { label: "Inspect Saved Tables on Disk", onClick: () => setInspect(note) },
          ]}
          loading={notes.loading()}
          error={notes.error()}
          onRetry={notes.reload}
          emptyText={filter().trim() ? "No notes match the filter" : "No notes"}
        />
      </div>
    </div>
  );
}
