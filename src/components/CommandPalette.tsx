import { isComposingKey } from "../composition";
import { storagePlaces } from "../connections/location";
import { linkedId } from "../connections/webLink";
import { runExport, runImport } from "../connections/transferActions";
import { openLocalFile } from "../openFile";
import { createEffect, createMemo, createSignal, For, Show, type JSX } from "solid-js";
import { Dynamic } from "solid-js/web";
import type { InfiniteData } from "@tanstack/solid-query";
import Folder from "lucide-solid/icons/folder";
import Keyboard from "lucide-solid/icons/keyboard";
import FolderOpen from "lucide-solid/icons/folder-open";
import Import from "lucide-solid/icons/import";
import PanelLeft from "lucide-solid/icons/panel-left";
import Plus from "lucide-solid/icons/plus";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import RotateCcw from "lucide-solid/icons/rotate-ccw";
import Search from "lucide-solid/icons/search";
import SettingsIcon from "lucide-solid/icons/settings";
import Upload from "lucide-solid/icons/upload";
import X from "lucide-solid/icons/x";
import { recentConnections, recentItems } from "../recentItems";
import { toggleSidebar } from "../sidebar";
import { connectionTabKey, SETTINGS_TAB_KEY, state, type OpenTab } from "../store";
import { activateTab, closeTab, openConnectionTab, openSettingsTab, openTab, reopenTab } from "../tabs";
import { openFolder, requestAppSelection, requestTableSelection } from "../viewRequests";
import { CONNECTION_TYPE_LABELS, type Connection, type ConnectionType } from "../connections/types";
import { itemIcon } from "../fileIcons";
import { folderLabel, pinnedFolders } from "../pinnedFolders";
import { parentPath } from "../views/fileSystemChanges";
import { queryClient } from "../views/spark/query";
import { noteListQuery, noteTabKey, noteTitle, openNote } from "../zeppelin/noteList";
import type { ZeppelinNoteInfo } from "../zeppelin/types";
import { requestAddConnection } from "../addConnection";
import { showShortcuts } from "./ShortcutsDialog";
import { requestRefresh } from "../refresh";
import { pointerMoved } from "./pointer";
import TypeIcon from "./TypeIcon";

export const [paletteOpen, setPaletteOpen] = createSignal(false);

interface PaletteItem {
  label: string;
  hint: string;
  icon: () => JSX.Element;
  shortcut?: string;
  /** The tab that the item opens. An open tab with this key is not a second result. */
  tabKey?: string;
  run: () => void;
}

interface PaletteSection {
  title?: string;
  items: PaletteItem[];
}

const typeIcon = (type?: ConnectionType) => () => <TypeIcon type={type} />;

const NO_MATCH = Infinity;
const MAX_RESULTS = 50;
const ICON_SIZE = 14;
const ZEPPELIN_TRASH_FOLDER = "~Trash";

const ADDRESS = /^\s*[a-z][a-z0-9+.-]*:\/\//i;
const YARN_APPLICATION_ID = /^application_\d+_\d+$/;
/** The name of a table with its database, for example sales.orders. Spark can put a catalog in front of it. */
const FULL_TABLE_NAME = /^(?:[\w-]+\.)?([\w-]+)\.([\w-]+)$/;
const WORD_SEPARATOR = /[\s\-_./]/;

/** True when the text has all letters of the query in their order. */
function hasLooseLetters(text: string, query: string): boolean {
  let from = 0;
  for (const letter of query) {
    const at = text.indexOf(letter, from);
    if (at < 0) return false;
    from = at + letter.length;
  }
  return true;
}

/**
 * A lower rank is a better match: the start of the text, the start of a word, a part of a word, then separate words
 * or loose letters. A long hint has the loose letters of almost each short query, so they count only in the label.
 * The query must be in lower case. This runs for each item on each key press, so it does not split the text into words.
 */
function matchRank(item: { label: string; hint: string }, query: string, words: string[]): number {
  const t = `${item.label} ${item.hint}`.toLowerCase();
  let at = t.indexOf(query);
  if (at === 0) return 0;
  if (at < 0) return words.every((word) => t.includes(word)) || hasLooseLetters(item.label.toLowerCase(), query) ? 3 : NO_MATCH;
  if (WORD_SEPARATOR.test(query)) return 2;
  for (; at > 0; at = t.indexOf(query, at + 1)) if (WORD_SEPARATOR.test(t[at - 1])) return 1;
  return 2;
}

export function rankItems<T extends { label: string; hint: string }>(items: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  const words = q.split(/\s+/);
  const byRank: T[][] = [[], [], [], []];
  for (const item of items) byRank[matchRank(item, q, words)]?.push(item);
  return byRank.flat();
}

/** An open item is in the results as a tab. */
function closedRecentItems(): OpenTab[] {
  const openKeys = new Set(state.tabs.map((tab) => tab.key));
  return recentItems().filter((item) => !openKeys.has(item.key));
}

function recentNoteItems(conn: Connection): PaletteItem[] {
  return closedRecentItems().filter((item) => item.kind === "note" && item.connectionId === conn.id).map((note) => ({
    label: note.title,
    hint: `Note · ${conn.name}`,
    icon: typeIcon(conn.type),
    run: () => openTab(note),
  }));
}

function noteItems(conn: Connection): PaletteItem[] {
  const notes = queryClient.getQueryData<ZeppelinNoteInfo[]>(noteListQuery(conn).queryKey);
  // After a start of the app, the list is not loaded.
  if (!notes) return recentNoteItems(conn);
  return notes.flatMap((note) => {
    const folders = (note.path ?? note.name).split("/").filter(Boolean).slice(0, -1);
    if (folders[0] === ZEPPELIN_TRASH_FOLDER) return [];
    const hint = ["Note", folders.join("/"), conn.name].filter(Boolean).join(" · ");
    return [{ label: noteTitle(note), hint, icon: typeIcon(conn.type), tabKey: noteTabKey(conn.id, note.id), run: () => openNote(conn, note) }];
  });
}

interface CachedApplication {
  id: string;
  name?: string | null;
}

/** The cache has one entry for each set of filters of a list. */
function cachedData<T>(conn: Connection, method: string): T[] {
  return queryClient.getQueriesData<T>({ queryKey: [conn.id, method] }).flatMap(([, data]) => data ?? []);
}

function openWithSelection(conn: Connection, id: string): void {
  requestAppSelection(conn.id, id);
  openConnectionTab(conn);
}

function applicationItems(conn: Connection, kind: string, apps: CachedApplication[]): PaletteItem[] {
  const unique = new Map(apps.map((app) => [app.id, app]));
  return [...unique.values()].map((app) => ({
    label: app.name || app.id,
    hint: `${kind} · ${app.id} · ${conn.name}`,
    icon: typeIcon(conn.type),
    run: () => openWithSelection(conn, app.id),
  }));
}

function topicItems(conn: Connection): PaletteItem[] {
  // The view hides the internal topics by default.
  const topics = cachedData<{ name: string; internal: boolean }[]>(conn, "kafka.topics").flat().filter((t) => !t.internal);
  const names = new Set(topics.map((topic) => topic.name));
  const hint = `Kafka topic · ${conn.name}`;
  const icon = typeIcon(conn.type);
  return [...names].map((name) => ({
    label: name,
    hint,
    icon,
    run: () => openWithSelection(conn, name),
  }));
}

function openTable(conn: Connection, database: string, table: string): void {
  requestTableSelection(conn.id, database, table);
  openConnectionTab(conn);
}

/** The cache has one list of tables for each database that the user opened. */
function tableItems(conn: Connection): PaletteItem[] {
  const lists = queryClient.getQueriesData<string[]>({ queryKey: [conn.id, `${conn.type}.tables`] });
  const icon = typeIcon(conn.type);
  return lists.flatMap(([key, tables]) => {
    const { database } = key[2] as { database: string };
    const hint = `Table · ${database} · ${conn.name}`;
    return (tables ?? []).map((table) => ({
      label: table,
      hint,
      icon,
      run: () => openTable(conn, database, table),
    }));
  });
}

/** Reads only the query cache. A request can cause a keychain prompt. */
function cachedItems(conn: Connection): PaletteItem[] {
  if (conn.enabled === false) return [];
  if (conn.type === "zeppelin") return noteItems(conn);
  if (conn.type === "spark-history") {
    return applicationItems(conn, "Spark application", cachedData<CachedApplication[]>(conn, "spark.applications").flat());
  }
  if (conn.type === "yarn") {
    return applicationItems(conn, "YARN application", cachedData<CachedApplication[]>(conn, "yarn.applications").flat());
  }
  if (conn.type === "spark-master") {
    const states = cachedData<{ applications: CachedApplication[] }>(conn, "sparkMaster.state");
    return applicationItems(conn, "Spark Standalone application", states.flatMap((s) => s.applications));
  }
  if (conn.type === "kafka") return topicItems(conn);
  if (conn.type === "hive" || conn.type === "glue") return tableItems(conn);
  if (conn.type === "flink") {
    return applicationItems(conn, "Flink job", cachedData<CachedApplication[]>(conn, "flink.jobs").flat());
  }
  if (conn.type === "emr") {
    const lists = cachedData<InfiniteData<{ clusters: CachedApplication[] }>>(conn, "emr.clusters");
    return applicationItems(conn, "EMR cluster", lists.flatMap((l) => l.pages).flatMap((page) => page.clusters));
  }
  return [];
}

function pinnedFolderItems(conn: Connection): PaletteItem[] {
  if (conn.enabled === false) return [];
  return pinnedFolders(conn.id).map((folder) => ({
    label: folderLabel(folder),
    hint: `Pinned folder · ${folder} · ${conn.name}`,
    icon: () => <Folder size={ICON_SIZE} />,
    run: () => openFolder(conn, folder),
  }));
}

function connectionItem(conn: Connection): PaletteItem {
  return {
    label: conn.name,
    hint: CONNECTION_TYPE_LABELS[conn.type],
    icon: typeIcon(conn.type),
    tabKey: connectionTabKey(conn.id),
    run: () => openConnectionTab(conn),
  };
}

function tabItem(tab: OpenTab): PaletteItem {
  return {
    label: tab.title,
    hint: "Open tab",
    icon: tab.kind === "settings" ? () => <SettingsIcon size={ICON_SIZE} /> : typeIcon(tab.connectionType),
    run: () => activateTab(tab.key),
  };
}

function recentFileItems(): PaletteItem[] {
  return closedRecentItems().filter((item) => item.kind === "file").map((file) => ({
    label: file.title,
    hint: `File · ${parentPath(file.filePath!)}`,
    icon: () => <Dynamic component={itemIcon(file.title, false)} size={ICON_SIZE} />,
    run: () => openTab(file),
  }));
}

function command(label: string, Icon: typeof Plus, run: () => void, shortcut?: string): PaletteItem {
  return { label, hint: "Command", icon: () => <Icon size={ICON_SIZE} />, run, shortcut };
}

const COMMANDS: PaletteItem[] = [
  command("Add connection", Plus, () => requestAddConnection()),
  command("Open file", FolderOpen, () => void openLocalFile()),
  command("Import connections", Import, () => void runImport()),
  command("Export connections", Upload, () => void runExport()),
  command("Toggle sidebar", PanelLeft, toggleSidebar, "⌘B"),
  command("Refresh", RefreshCw, () => { if (state.activeTab) requestRefresh(state.activeTab); }, "⌘R"),
  command("Close tab", X, () => { if (state.activeTab) closeTab(state.activeTab); }, "⌘W"),
  command("Reopen closed tab", RotateCcw, reopenTab, "⇧⌘T"),
  { ...command("Settings", SettingsIcon, openSettingsTab, "⌘,"), tabKey: SETTINGS_TAB_KEY },
  command("Keyboard shortcuts", Keyboard, showShortcuts, "⌘/"),
];

function startSections(): PaletteSection[] {
  const openKeys = new Set(state.tabs.map((tab) => tab.key));
  const connections = [...new Set([...recentConnections(), ...state.connections])]
    .filter((conn) => !openKeys.has(connectionTabKey(conn.id)));
  return [
    { title: "Open tabs", items: state.tabs.map(tabItem) },
    { title: "Connections", items: connections.map(connectionItem) },
    { title: "Commands", items: COMMANDS },
  ].filter((section) => section.items.length > 0);
}

function linkedNote(conn: Connection, id: string): PaletteItem {
  const loaded = queryClient.getQueryData<ZeppelinNoteInfo[]>(noteListQuery(conn).queryKey)?.find((note) => note.id === id);
  const note = loaded ?? { id, name: id };
  return { label: noteTitle(note), hint: `Note · ${conn.name}`, icon: typeIcon(conn.type), run: () => openNote(conn, note) };
}

function linkedApplication(conn: Connection, id: string): PaletteItem {
  return { label: id, hint: `Open in ${conn.name}`, icon: typeIcon(conn.type), run: () => openWithSelection(conn, id) };
}

function linkedFolder(conn: Connection, folder: string): PaletteItem {
  return { label: folder, hint: `Open in ${conn.name}`, icon: typeIcon(conn.type), run: () => openFolder(conn, folder) };
}

function linkedItem(conn: Connection, id: string): PaletteItem {
  if (conn.type === "zeppelin") return linkedNote(conn, id);
  return conn.type === "hdfs" ? linkedFolder(conn, id) : linkedApplication(conn, id);
}

function linkedItems(link: string): PaletteItem[] {
  return state.connections.filter((conn) => conn.enabled !== false).flatMap((conn) => {
    const id = linkedId(conn, link);
    return id ? [linkedItem(conn, id)] : [];
  });
}

function storageItems(address: string): PaletteItem[] {
  return storagePlaces(address, state.connections).map(({ conn, folder }) => ({
    label: address,
    hint: `Open in ${conn.name}`,
    icon: typeIcon(conn.type),
    run: () => openFolder(conn, folder),
  }));
}

/** The lists that are loaded can lack an application that a person copied from a log. */
function applicationIdItems(text: string): PaletteItem[] {
  if (!YARN_APPLICATION_ID.test(text)) return [];
  return state.connections
    .filter((conn) => conn.enabled !== false && (conn.type === "yarn" || conn.type === "spark-history"))
    .filter((conn) => !cachedItems(conn).some((item) => `${item.label} ${item.hint}`.includes(text)))
    .map((conn) => linkedApplication(conn, text));
}

function fullTableNameItems(text: string): PaletteItem[] {
  // The catalogs keep the names in lower case.
  const [, database, table] = text.replaceAll("`", "").toLowerCase().match(FULL_TABLE_NAME) ?? [];
  if (!table) return [];
  return state.connections.filter((conn) => conn.enabled !== false && (conn.type === "hive" || conn.type === "glue"))
    .filter((conn) => {
      const databases = cachedData<string[]>(conn, `${conn.type}.databases`).flat();
      return databases.length === 0 || databases.includes(database);
    })
    .map((conn) => ({
      label: `${database}.${table}`,
      hint: `Open in ${conn.name}`,
      icon: typeIcon(conn.type),
      run: () => openTable(conn, database, table),
    }));
}

function searchResults(query: string): PaletteItem[] {
  const text = query.trim();
  const linked = [...storageItems(text), ...linkedItems(text)];
  if (linked.length > 0) return linked;
  const cached = state.connections.flatMap(cachedItems);
  const connections = state.connections.map(connectionItem);
  const shownTabs = new Set([...cached, ...connections, ...COMMANDS].map((item) => item.tabKey));
  const all = [
    ...connections,
    ...state.tabs.filter((tab) => !shownTabs.has(tab.key)).map(tabItem),
    ...COMMANDS,
    ...recentFileItems(),
    ...state.connections.flatMap(pinnedFolderItems),
    ...cached,
  ];
  return [...rankItems(all, query).slice(0, MAX_RESULTS), ...applicationIdItems(text), ...fullTableNameItems(text)];
}

function paletteSections(query: string): PaletteSection[] {
  if (query.trim() === "") return startSections();
  return [{ items: searchResults(query) }];
}

function MatchedLabel(props: { label: string; query: string }) {
  const text = () => props.query.trim();
  const start = () => (text() === "" ? -1 : props.label.toLowerCase().indexOf(text().toLowerCase()));
  const end = () => start() + text().length;
  return (
    <span class="palette-label">
      <Show when={start() >= 0} fallback={props.label}>
        {props.label.slice(0, start())}<mark>{props.label.slice(start(), end())}</mark>{props.label.slice(end())}
      </Show>
    </span>
  );
}

const LIST_ID = "palette-results";
const optionId = (index: number) => `${LIST_ID}-${index}`;

export default function CommandPalette() {
  const [query, setQuery] = createSignal("");
  const [index, setIndex] = createSignal(0);
  let input: HTMLInputElement | undefined;
  let list: HTMLDivElement | undefined;

  const sections = createMemo(() => {
    if (!paletteOpen()) return [];
    let next = 0;
    return paletteSections(query())
      .map(({ title, items }) => ({ title, rows: items.map((item) => ({ item, index: next++ })) }));
  });
  const results = createMemo(() => sections().flatMap(({ rows }) => rows.map(({ item }) => item)));

  let previous: Element | null = null;
  createEffect(() => {
    if (!paletteOpen()) {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
      previous = null;
      return;
    }
    previous ??= document.activeElement;
    setQuery("");
    setIndex(0);
    input?.focus();
  });

  function highlight(next: number) {
    setIndex(next);
    list?.querySelectorAll('[role="option"]')[next]?.scrollIntoView?.({ block: "nearest" });
  }

  function move(delta: 1 | -1) {
    const count = results().length;
    if (count > 0) highlight((index() + delta + count) % count);
  }

  function pick(item: PaletteItem) {
    setPaletteOpen(false);
    item.run();
  }

  function onKeyDown(e: KeyboardEvent) {
    if (isComposingKey(e)) return;
    if (e.key === "Escape") { setPaletteOpen(false); return; }
    if (e.key === "ArrowDown") { e.preventDefault(); move(1); return; }
    if (e.key === "ArrowUp") { e.preventDefault(); move(-1); return; }
    if (e.key === "Enter") {
      // The focus goes back to the button that opened the list, and the same key press must not push it.
      e.preventDefault();
      const item = results()[index()];
      if (item) pick(item);
    }
  }

  return (
    <Show when={paletteOpen()}>
      <div class="palette-backdrop" onMouseDown={() => setPaletteOpen(false)}>
        <div class="palette" onMouseDown={(e) => e.stopPropagation()}>
          <div class="palette-input">
            <Search size={14} />
            <input
              ref={input}
              role="combobox"
              aria-label="Search"
              aria-expanded="true"
              aria-controls={LIST_ID}
              aria-activedescendant={results().length > 0 ? optionId(index()) : undefined}
              placeholder="Search connections, commands, notes, applications, tables"
              value={query()}
              onInput={(e) => { setQuery(e.currentTarget.value); setIndex(0); if (list) list.scrollTop = 0; }}
              onKeyDown={onKeyDown}
            />
          </div>
          <div class="palette-list" ref={list} id={LIST_ID} role="listbox" aria-label="Results">
            <For each={sections()}>
              {(section) => (
                <div role={section.title ? "group" : "presentation"} aria-label={section.title}>
                  <Show when={section.title}>
                    <div class="palette-heading" aria-hidden="true">{section.title}</div>
                  </Show>
                  <For each={section.rows}>
                    {({ item, index: row }) => (
                      <div
                        id={optionId(row)}
                        role="option"
                        aria-selected={row === index()}
                        class={`palette-item ${row === index() ? "active" : ""}`}
                        onMouseMove={(e) => { if (pointerMoved(e)) setIndex(row); }}
                        onClick={() => pick(item)}
                      >
                        <span class="palette-icon" aria-hidden="true"><Dynamic component={item.icon} /></span>
                        <MatchedLabel label={item.label} query={query()} />
                        <Show when={item.shortcut} fallback={<span class="hint">{item.hint}</span>}>
                          <span class="kbd">{item.shortcut}</span>
                        </Show>
                      </div>
                    )}
                  </For>
                </div>
              )}
            </For>
            <Show when={results().length === 0}>
              <div class="palette-empty">
                No results
                <Show when={state.connections.length > 0}>
                  <p>{ADDRESS.test(query()) ? "None of your connections can open this address." : "Search finds notes, jobs, topics and tables only after you open the connection."}</p>
                </Show>
              </div>
            </Show>
          </div>
          <div class="palette-footer">
            <span><span class="kbd">↑↓</span> Select</span>
            <span><span class="kbd">↩</span> Open</span>
            <span><span class="kbd">esc</span> Close</span>
          </div>
        </div>
      </div>
    </Show>
  );
}
